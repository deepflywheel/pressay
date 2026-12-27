package com.deepflywheel.pressay

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

/**
 * Protocol consistency playback gatekeeping (Kotlin mirror side).
 *
 * Fixture is provided by `packages/speech/code/scripts/generate-provider-conformance.mjs`
 * Generated from TS implementation; this test ensures that the Android IME's image implementation does not drift from the speech package.
 * Any changes to the protocol on either side must regenerate the fixture and ensure that both TS and Kotlin pass the check at the same time.
 */
class ProviderConformanceTest {
  private val fixture: JSONObject by lazy {
    val path = System.getProperty("pressay.speechFixtures")
      ?: error("缺少 pressay.speechFixtures 系统属性")
    JSONObject(File(path).readText())
  }

  @Test
  fun sonioxOGG使用容器检测及省略原始PCM参数() {
    val adapter = SonioxAdapter()
    val config = JSONObject(adapter.openMessages(input(fixture.getJSONObject("providers").getJSONObject("soniox"))).single())
    assertEquals("auto", config.getString("audio_format"))
    assertEquals(false, config.has("sample_rate"))
    assertEquals(false, config.has("num_channels"))
  }

  @Test
  fun punctuationDoesNotShiftFinalOrPartialSpeech() {
    for (isFinal in listOf(true, false)) {
      val tokens = JSONArray("""[
        {"text":" “","is_final":$isFinal},
        {"text":"word","start_ms":200,"end_ms":1100,"is_final":$isFinal},
        {"text":"!”","end_ms":5200,"is_final":$isFinal},
        {"text":" ","is_final":$isFinal}
      ]""")
      val event = SonioxAdapter().decode(JSONObject().put("tokens", tokens)).single()
      assertEquals(ProviderDecodeEvent.Transcript(" “word!” ", null, isFinal, 200.0, 1100.0), event)
    }
  }

  private fun input(providerSpec: JSONObject): ProviderSessionInput {
    val shared = fixture.getJSONObject("input")
    return ProviderSessionInput(
      model = providerSpec.getString("model"),
      credentialSecret = shared.getString("credentialSecret"),
      websocketUrl = providerSpec.getString("websocketUrl"),
      sampleRateHz = shared.getInt("sampleRateHz"),
      terms = shared.getJSONArray("terms"),
      languageHints = shared.getJSONArray("languageHints")
    )
  }

  /** org.json unordered: Structural equivalence comparison based on canonical serialization with sorted keys. */
  private fun canonical(value: Any?): String = when (value) {
    is JSONObject -> value.keys().asSequence().sorted()
      .joinToString(prefix = "{", postfix = "}") { key -> "\"$key\":${canonical(value.get(key))}" }

    is JSONArray -> (0 until value.length())
      .joinToString(prefix = "[", postfix = "]") { index -> canonical(value.get(index)) }

    is String -> JSONObject.quote(value)

    JSONObject.NULL, null -> "null"

    is Number -> value.toDouble().let { if (it == it.toLong().toDouble()) it.toLong().toString() else it.toString() }

    else -> value.toString()
  }

  private fun normalizeTaskId(rawMessage: String): JSONObject {
    val message = JSONObject(rawMessage)
    message.optJSONObject("header")?.let { header ->
      if (header.has("task_id")) header.put("task_id", "<TASK_ID>")
    }
    return message
  }

  private fun projectEvents(events: List<ProviderDecodeEvent>): JSONArray {
    val projected = JSONArray()
    for (event in events) {
      projected.put(
        when (event) {
          is ProviderDecodeEvent.Ready -> JSONObject().put("kind", "ready")

          is ProviderDecodeEvent.Transcript -> JSONObject()
            .put("kind", if (event.isFinal) "final" else "partial")
            .put("text", event.text)
            .apply { if (event.isFinal && event.language != null) put("language", event.language) }

          is ProviderDecodeEvent.AudioProgress -> JSONObject().put("kind", "audio_progress").put("processedAudioMs", event.processedAudioMs)

          is ProviderDecodeEvent.Finalized -> JSONObject().put("kind", "finalized")

          is ProviderDecodeEvent.Failure -> JSONObject().put("kind", "error").put("retryable", event.retryable)
        }
      )
    }
    return projected
  }

  private fun forEachProvider(block: (providerId: String, spec: JSONObject, adapter: ProviderAdapter) -> Unit) {
    val providers = fixture.getJSONObject("providers")
    assertEquals(
      "fixture 与 Android adapter 目录必须双向穷尽",
      providers.keys().asSequence().toSet(),
      ProviderAdapters.supportedProviderIds.toSet()
    )
    for (providerId in ProviderAdapters.supportedProviderIds) {
      val spec = providers.getJSONObject(providerId)
      val adapter = ProviderAdapters.create(providerId)
      assertNotNull("缺少 adapter：$providerId", adapter)
      block(providerId, spec, adapter!!)
    }
  }

  @Test
  fun 宿主信任与网络帧合同已关闭() {
    forEachProvider { providerId, spec, adapter ->
      val cases = spec.getJSONArray("hostCases")
      for (index in 0 until cases.length()) {
        val case = cases.getJSONObject(index)
        assertEquals(
          "$providerId host ${case.getString("host")}",
          case.getBoolean("trusted"),
          adapter.isTrustedHost(case.getString("host"))
        )
      }
      assertEquals("$providerId networkFrameBytes", spec.getInt("networkFrameBytes"), adapter.networkFrameBytes)
    }
  }

  @Test
  fun URL请求头就绪消息及握手符合夹具() {
    forEachProvider { providerId, spec, adapter ->
      val sessionInput = input(spec)
      assertEquals("$providerId url", spec.getString("url"), adapter.buildUrl(sessionInput))
      assertEquals(
        "$providerId headers",
        canonical(spec.getJSONObject("headers")),
        canonical(JSONObject(adapter.headers(sessionInput) as Map<*, *>))
      )
      assertEquals("$providerId readyOnOpen", spec.getBoolean("readyOnOpen"), adapter.readyOnOpen)
      val expectedOpen = spec.getJSONArray("openMessages")
      val actualOpen = adapter.openMessages(sessionInput).map(::normalizeTaskId)
      assertEquals("$providerId openMessages 数量", expectedOpen.length(), actualOpen.size)
      actualOpen.forEachIndexed { index, message ->
        assertEquals("$providerId openMessages[$index]", canonical(expectedOpen.get(index)), canonical(message))
      }
      val expectedFinish = spec.getJSONArray("finishMessages")
      val actualFinish = adapter.finishMessages().map(::normalizeTaskId)
      assertEquals("$providerId finishMessages 数量", expectedFinish.length(), actualFinish.size)
      actualFinish.forEachIndexed { index, message ->
        assertEquals("$providerId finishMessages[$index]", canonical(expectedFinish.get(index)), canonical(message))
      }
    }
  }

  @Test
  fun 打开并完成分享任务ID() {
    forEachProvider { providerId, spec, adapter ->
      val sessionInput = input(spec)
      val openIds = adapter.openMessages(sessionInput)
        .mapNotNull { JSONObject(it).optJSONObject("header")?.optString("task_id")?.ifBlank { null } }
      val finishIds = adapter.finishMessages()
        .mapNotNull { JSONObject(it).optJSONObject("header")?.optString("task_id")?.ifBlank { null } }
      assertEquals("$providerId task id 一致", openIds.take(finishIds.size), finishIds)
    }
  }

  @Test
  fun 解码重赛比赛赛程() {
    forEachProvider { providerId, spec, adapter ->
      val cases = spec.getJSONArray("decodeCases")
      for (index in 0 until cases.length()) {
        val case = cases.getJSONObject(index)
        val events = adapter.decode(case.getJSONObject("message"))
        assertEquals(
          "$providerId decode case: ${case.getString("name")}",
          canonical(case.getJSONArray("events")),
          canonical(projectEvents(events))
        )
      }
    }
  }
}
