package com.deepflywheel.pressay

import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * Implementation of the vendor protocol image for Android IME.
 *
 * The unique fact of the protocol belongs to `packages/speech/code` (TS adapter); this document cannot run this package.
 * The image of the native process must be `packages/speech/code/fixtures/provider-conformance.json`.
 * The playback of the access control should remain consistent; unauthorized expansion or deviation from the protocol is prohibited here.
 */

/** Provider-neutral decoding event: Public projection of the mirrored speech package ProviderEvent. */
sealed class ProviderDecodeEvent {
  object Ready : ProviderDecodeEvent()
  data class Transcript(
    val text: String,
    val language: String?,
    val isFinal: Boolean,
    val startMs: Double? = null,
    val endMs: Double? = null
  ) : ProviderDecodeEvent()
  data class AudioProgress(val processedAudioMs: Double) : ProviderDecodeEvent()
  object Finalized : ProviderDecodeEvent()
  data class Failure(val retryable: Boolean) : ProviderDecodeEvent()
}

data class ProviderSessionInput(
  val model: String,
  val credentialSecret: String,
  val websocketUrl: String,
  val sampleRateHz: Int,
  /** Provider Bias Term: **Term String** array. The `heardAs` in the lexicon is stripped away at the caller, not included in ASR. */
  val terms: JSONArray,
  val languageHints: JSONArray
)

interface ProviderAdapter {
  val providerId: String

  /** true indicates that the open frame is considered ready once it has been sent; false indicates waiting for the provider's readiness event. */
  val readyOnOpen: Boolean
  val supportsAudioProgress: Boolean get() = false
  val networkFrameBytes: Int
  fun isTrustedHost(host: String): Boolean
  fun buildUrl(input: ProviderSessionInput): String
  fun headers(input: ProviderSessionInput): Map<String, String>
  fun openMessages(input: ProviderSessionInput): List<String>
  fun finishMessages(): List<String>
  fun decode(message: JSONObject): List<ProviderDecodeEvent>
}

object ProviderAdapters {
  /** This mirror implements a real-adapted provider; ticket requests are used to declare its capability set. */
  val supportedProviderIds: List<String> = listOf("soniox", "bailian")

  /** The Adapter has internal state (language weight / task id), which must be created each time a connection is established. */
  fun create(providerId: String): ProviderAdapter? = when (providerId) {
    "soniox" -> SonioxAdapter()
    "bailian" -> BailianAdapter()
    else -> null
  }

  private const val SAMPLE_BYTES_PER_MS = 16_000 * 2 / 1_000

  const val DEFAULT_FRAME_BYTES = SAMPLE_BYTES_PER_MS * 20
}

private fun JSONObject.audioTime(key: String): Double? = (opt(key) as? Number)?.toDouble()?.takeIf { it.isFinite() }?.coerceAtLeast(0.0)

private fun isControlToken(text: String): Boolean = text.trim().matches(Regex("^<[^>]+>$"))

private fun addLanguageWeight(weights: MutableMap<String, Int>, language: String?, text: String) {
  val normalized = language?.lowercase()?.split('-')?.firstOrNull()?.ifBlank { null } ?: return
  val weight = text.count { it.isLetterOrDigit() }
  if (weight > 0) weights[normalized] = (weights[normalized] ?: 0) + weight
}

private fun dominantLanguage(vararg sources: Map<String, Int>): String? {
  val totals = mutableMapOf<String, Int>()
  for (source in sources) {
    for ((language, weight) in source) {
      totals[language] = (totals[language] ?: 0) + weight
    }
  }
  return totals.maxByOrNull { it.value }?.takeIf { it.value > 0 }?.key
}

class SonioxAdapter : ProviderAdapter {
  override val providerId = "soniox"
  override val supportsAudioProgress = true
  override val readyOnOpen = true
  override val networkFrameBytes = ProviderAdapters.DEFAULT_FRAME_BYTES
  private val spoken = Regex("[\\p{L}\\p{N}]")
  private val finalLanguageWeights = mutableMapOf<String, Int>()
  private var previewLanguageWeights = mapOf<String, Int>()

  override fun isTrustedHost(host: String): Boolean = host == "soniox.com" || host.endsWith(".soniox.com")

  override fun buildUrl(input: ProviderSessionInput): String = input.websocketUrl

  // Soniox credentials are sent with the connection; the api_key in the connection message is no longer accepted since 2027-01-15.
  override fun headers(input: ProviderSessionInput): Map<String, String> = mapOf("authorization" to "Bearer ${input.credentialSecret}")

  override fun openMessages(input: ProviderSessionInput): List<String> {
    val config = JSONObject()
      .put("model", input.model)
      .put("audio_format", "auto")
    if (input.languageHints.length() > 0) {
      config.put("language_hints", input.languageHints)
      config.put("language_hints_strict", false)
    }
    config.put("enable_language_identification", true)
    config.put("enable_endpoint_detection", false)
    if (input.terms.length() > 0) {
      config.put("context", JSONObject().put("terms", input.terms))
    }
    return listOf(config.toString())
  }

  override fun finishMessages(): List<String> = listOf(JSONObject().put("type", "finalize").toString())

  override fun decode(message: JSONObject): List<ProviderDecodeEvent> {
    if (message.has("error_code") || message.has("error_message")) {
      val code = message.optInt("error_code")
      return listOf(ProviderDecodeEvent.Failure(retryable = code !in listOf(401, 402, 403)))
    }
    val tokens = message.optJSONArray("tokens") ?: JSONArray()
    val finals = StringBuilder()
    val partials = StringBuilder()
    var finalStartMs: Double? = null
    var finalEndMs = 0.0
    var partialStartMs: Double? = null
    var partialEndMs: Double? = null
    var finalized = message.optBoolean("finished")
    val nextPreviewWeights = mutableMapOf<String, Int>()
    for (index in 0 until tokens.length()) {
      val token = tokens.optJSONObject(index) ?: continue
      val text = token.optString("text")
      val isFinal = token.optBoolean("is_final")
      if (isFinal && text.trim().lowercase() == "<fin>") finalized = true
      if (isControlToken(text)) continue
      val language = token.optString("language").takeIf { it.isNotBlank() }
      if (isFinal) {
        if (spoken.containsMatchIn(text)) {
          if (finalStartMs == null) finalStartMs = token.audioTime("start_ms") ?: 0.0
          finalEndMs = maxOf(finalStartMs, token.audioTime("end_ms") ?: 0.0)
        }
        finals.append(text)
        addLanguageWeight(finalLanguageWeights, language, text)
      } else {
        if (spoken.containsMatchIn(text)) {
          if (partialStartMs == null) partialStartMs = token.audioTime("start_ms") ?: 0.0
          partialEndMs = maxOf(partialStartMs, token.audioTime("end_ms") ?: 0.0)
        }
        partials.append(text)
        addLanguageWeight(nextPreviewWeights, language, text)
      }
    }
    previewLanguageWeights = nextPreviewWeights
    val events = mutableListOf<ProviderDecodeEvent>()
    if (finals.isNotEmpty()) {
      events.add(
        ProviderDecodeEvent.Transcript(
          finals.toString(),
          dominantLanguage(finalLanguageWeights, previewLanguageWeights),
          isFinal = true,
          startMs = finalStartMs,
          endMs = finalEndMs
        )
      )
    }
    if (partials.isNotEmpty()) {
      events.add(ProviderDecodeEvent.Transcript(partials.toString(), null, isFinal = false, startMs = partialStartMs, endMs = partialEndMs))
    }
    val progress = message.opt("total_audio_proc_ms")
    if (progress is Number && progress.toDouble().isFinite() && progress.toDouble() >= 0) {
      events.add(ProviderDecodeEvent.AudioProgress(progress.toDouble()))
    }
    if (finalized) events.add(ProviderDecodeEvent.Finalized)
    return events
  }
}

class BailianAdapter(
  private val taskId: String = UUID.randomUUID().toString().replace("-", "")
) : ProviderAdapter {
  override val providerId = "bailian"
  override val readyOnOpen = false
  override val networkFrameBytes = ProviderAdapters.DEFAULT_FRAME_BYTES

  override fun isTrustedHost(host: String): Boolean = host == "dashscope.aliyuncs.com"

  override fun buildUrl(input: ProviderSessionInput): String = input.websocketUrl

  override fun headers(input: ProviderSessionInput): Map<String, String> = mapOf("authorization" to "Bearer ${input.credentialSecret}")

  override fun openMessages(input: ProviderSessionInput): List<String> {
    val vocabulary = buildVocabulary(input.terms)
    val parameters = JSONObject()
      .put("sample_rate", input.sampleRateHz)
      .put("format", "opus")
      .put("semantic_punctuation_enabled", false)
    if (vocabulary.length() > 0) parameters.put("vocabulary", vocabulary)
    return listOf(
      JSONObject()
        .put(
          "header",
          JSONObject()
            .put("action", "run-task")
            .put("task_id", taskId)
            .put("streaming", "duplex")
        )
        .put(
          "payload",
          JSONObject()
            .put("task_group", "audio")
            .put("task", "asr")
            .put("function", "recognition")
            .put("model", input.model)
            .put("parameters", parameters)
            .put("input", JSONObject())
        )
        .toString()
    )
  }

  override fun finishMessages(): List<String> = listOf(
    JSONObject()
      .put(
        "header",
        JSONObject()
          .put("action", "finish-task")
          .put("task_id", taskId)
          .put("streaming", "duplex")
      )
      .put("payload", JSONObject().put("input", JSONObject()))
      .toString()
  )

  override fun decode(message: JSONObject): List<ProviderDecodeEvent> {
    val header = message.optJSONObject("header")
    return when (header?.optString("event")) {
      "task-started" -> listOf(ProviderDecodeEvent.Ready)

      "task-finished" -> listOf(ProviderDecodeEvent.Finalized)

      "task-failed" -> {
        val code = header.optString("error_code").lowercase()
        val invalidGrant = code.contains("auth") || code.contains("key") || code.contains("401")
        listOf(ProviderDecodeEvent.Failure(retryable = !invalidGrant))
      }

      "result-generated" -> {
        val sentence = message.optJSONObject("payload")?.optJSONObject("output")?.optJSONObject("sentence")
        val text = sentence?.optString("text") ?: ""
        if (text.isBlank()) {
          emptyList()
        } else {
          listOf(
            ProviderDecodeEvent.Transcript(
              text,
              sentence?.optString("language")?.takeIf { it.isNotBlank() },
              isFinal = sentence?.optBoolean("sentence_end") == true,
              startMs = sentence?.audioTime("begin_time"),
              endMs = sentence?.audioTime("end_time")
            )
          )
        }
      }

      else -> emptyList()
    }
  }

  private fun buildVocabulary(terms: JSONArray): JSONObject {
    val vocabulary = JSONObject()
    for (index in 0 until terms.length()) {
      val term = terms.optString(index).trim()
      if (term.isEmpty() || vocabulary.has(term) || !isValidVocabularyTerm(term)) continue
      vocabulary.put(term, 4)
      if (vocabulary.length() >= 2_000) break
    }
    return vocabulary
  }

  private fun isValidVocabularyTerm(term: String): Boolean = if (term.any { it.code > 0x7f }) {
    term.codePointCount(0, term.length) <= 15
  } else {
    term.split(Regex("\\s+")).size <= 7
  }
}
