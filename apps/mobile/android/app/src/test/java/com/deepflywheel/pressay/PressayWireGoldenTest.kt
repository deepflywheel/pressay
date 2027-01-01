package com.deepflywheel.pressay

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

/** Generate a bidirectional collection of serializer and server-side contract fixtures. */
class PressayWireGoldenTest {
  @Test fun onlyAllowlistedFailureReasonsAreSent() {
    fun body(name: String, reason: String?) = PressayWirePayloads.runTerminal("local", name, "1", "command", reason)
    for (reason in PressayRunFailure.entries) {
      assertEquals(reason.wireValue, body("run_failed", reason.wireValue).getString("reason"))
    }
    assertEquals("unknown", body("run_failed", "private text").getString("reason"))
    assertEquals("unknown", body("run_editable_failed", null).getString("reason"))
    assertEquals(false, body("run_cancelled", "timeout").has("reason"))
  }

  @Test fun transcriptFieldsAreRestrictedByKind() {
    val partial = PressayWirePayloads.transcript("transcript_partial", "hello", "en", 0.0, 10.0)
    val final = PressayWirePayloads.transcript("transcript_final", "hello", "en", 0.0, 10.0)
    val common = setOf("type", "text", "startMs", "endMs")
    assertEquals(common, partial.keys().asSequence().toSet())
    assertEquals(common + "language", final.keys().asSequence().toSet())
  }

  @Test fun 终态携带本次按键时间而补报不虚构时间() {
    val at = "2026-12-24T04:00:00Z"
    val body = PressayWirePayloads.runTerminal("id", "run_empty", "1", "dictation", startKeyPressedAt = at)
    assertEquals(at, body.getString("startKeyPressedAt"))
    assertEquals(false, PressayWirePayloads.runTerminal("id", "run_editable_inserted", "1", "dictation").has("startKeyPressedAt"))
  }

  @Test
  fun 空语言使用产品默认值而不更改保存的偏好() {
    val cases = JSONArray(File(System.getProperty("pressay.spokenLanguagesFixture")).readText())
    for (index in 0 until cases.length()) {
      val row = cases.getJSONObject(index)
      val saved = row.getJSONArray("saved")
      val before = saved.toString()
      val effective = PressayWirePayloads.effectiveSpokenLanguages(saved)
      assertEquals(row.getString("name"), row.getJSONArray("effective").toString(), effective.toString())
      val config = PressayWirePayloads.startConfig("auto", saved, JSONArray(), "dictation")
      assertEquals(effective.toString(), config.getJSONArray("spokenLanguages").toString())
      effective.put("es")
      assertEquals(before, saved.toString())
    }
  }

  @Test
  fun 观察丰富原运行无须确认旧客户() {
    for (outcome in listOf("unmodified", "modified")) {
      val body = PressayWirePayloads.runTerminal("local", "run_editable_inserted", "1", "dictation", dictationObservation = outcome)
      assertEquals("local", body.getString("eventId"))
      assertEquals(outcome, body.getString("dictationObservation"))
    }
    assertEquals(false, PressayWirePayloads.runTerminal("local", "run_editable_inserted", "1", "dictation").has("dictationObservation"))
  }

  @Test
  fun 失败运行携带固定原因成功省略之() {
    val failed = PressayWirePayloads.runTerminal("run-id", "run_failed", "1.0", "dictation", reason = "network_unavailable")
    val success = PressayWirePayloads.runTerminal("run-id", "run_editable_inserted", "1.0", "dictation")
    assertEquals("network_unavailable", failed.getString("reason"))
    assertEquals(false, success.has("reason"))
  }

  @Test
  fun 终态在失败时仍携带服务器身份失败前明确置空() {
    val id = "00112233-4455-4677-8899-aabbccddeeff"
    for (name in listOf("run_editable_inserted", "run_failed", "run_cancelled", "run_empty")) {
      val body = PressayWirePayloads.runTerminal("local", name, "1", "dictation", serverRunId = id)
      assertEquals(id, body.getString("serverRunId"))
      assertEquals("local", body.getString("eventId"))
    }
    val missing = PressayWirePayloads.runTerminal("local", "run_failed", "1", "dictation")
    assertEquals(true, missing.has("serverRunId"))
    assertEquals(true, missing.isNull("serverRunId"))
  }

  @Test
  fun 产品模式可选翻译保持语音输入模式() {
    val translation = PressayWirePayloads.runTerminal("local", "run_editable_inserted", "1", PressayRunMode.TRANSLATION.wireMode, productMode = PressayRunMode.TRANSLATION.productMode)
    assertEquals("dictation", translation.getString("mode"))
    assertEquals("translation", translation.getString("productMode"))
    assertEquals(false, PressayWirePayloads.runTerminal("local", "run_editable_inserted", "1", "dictation").has("productMode"))
  }

  @Test
  fun 写命令允许空材料偏好补丁仅携带最后选择() {
    val command = PressayWirePayloads.command("request", "", "写一封请假邮件", JSONArray(), "zh-TW")
    assertEquals("writing", command.getString("semantics"))
    assertEquals("", command.getString("text"))
    assertEquals("{\"lastTranslationLanguage\":\"ja\"}", PressayWirePayloads.lastTranslationLanguage("ja").toString())
  }

  @Test
  fun 仅空闲预热使用IME恢复槽() {
    val providers = listOf("soniox", "bailian")
    assertEquals("ime", PressayWirePayloads.createSpeechRun("warm", null, providers, true).getString("warmHolder"))
    assertEquals(false, PressayWirePayloads.createSpeechRun("cold", null, providers).has("warmHolder"))
    assertEquals(false, PressayWirePayloads.createSpeechRun("fallback", "soniox", providers).has("warmHolder"))
  }

  private val fixtureRoot: File by lazy {
    val root = System.getProperty("pressay.recordedSamplesRoot")
      ?: error("缺少 pressay.recordedSamplesRoot 系统属性")
    File(root, "android-ime")
  }

  private val supported = setOf(
    "speech-files-grant.json",
    "speech-files-complete.json",
    "speech-runs-create-file.json",
    "dictionary-candidates.json",
    "events-direct-delivery.json",
    "events-audio-encoding-failed.json",
    "events-speech-connect-failed.json",
    "speech-runs-create-avoid-provider.json",
    "speech-runs-create.json",
    "commands-create.json",
    "ws-asr-started.json",
    "ws-cancel.json",
    "ws-start.json",
    "ws-stop.json",
    "ws-segmented-start-resume.json",
    "ws-recording-stopped.json",
    "ws-segmented-stop-deadline.json",
    "ws-segmented-stop-finalized.json",
    "ws-segmented-transcript-final.json",
    "ws-transcript-final-with-language.json",
    "ws-transcript-final.json",
    "ws-transcript-partial.json"
  )

  @Test
  fun 每台AndroidFixture均由运行时序列化器生产() {
    val fixtureFiles = fixtureRoot.listFiles { file -> file.extension == "json" }
      ?.associateBy { it.name }
      ?: error("找不到 Android recorded samples：$fixtureRoot")
    assertEquals("fixture 与原生 serializer case 必须双向穷尽", supported, fixtureFiles.keys)

    for ((name, file) in fixtureFiles) {
      val sample = JSONObject(file.readText())
      val expected = if (sample.has("message")) sample.getJSONObject("message") else sample.getJSONObject("body")
      assertEquals(name, canonical(expected), canonical(actual(name, expected)))
    }
  }

  private fun actual(name: String, expected: JSONObject): JSONObject = when (name) {
    "speech-files-grant.json" -> PressayWirePayloads.grantSpeechFile(expected.getString("requestId"))

    "speech-files-complete.json" -> PressayWirePayloads.completeSpeechFile(expected.getString("requestId"), expected.getString("status"), expected.getString("mode"), expected.getLong("durationMs"))

    "speech-runs-create-file.json" -> PressayWirePayloads.createFileSpeechRun(expected.getString("requestId"), expected.getString("fileTaskId"), expected.getString("fileTranscript"))

    "events-direct-delivery.json", "events-audio-encoding-failed.json" -> PressayWirePayloads.runTerminal(
      expected.getString("eventId"),
      expected.getString("name"),
      expected.getString("clientVersion"),
      expected.getString("mode"),
      reason = expected.optString("reason").ifBlank { null }
    )

    "events-speech-connect-failed.json" -> PressayWirePayloads.speechConnectFailed(
      expected.getString("eventId"),
      expected.getString("clientVersion"),
      expected.getString("speechProvider"),
      PressaySpeechConnectFailureReason.entries.single { it.wireValue == expected.getString("reason") }
    )

    "speech-runs-create.json", "speech-runs-create-avoid-provider.json" -> PressayWirePayloads.createSpeechRun(
      expected.getString("requestId"),
      expected.optString("avoidProviderId").ifBlank { null },
      expected.getJSONArray("supportedProviderIds").strings(),
      prewarm = expected.optString("warmHolder") == "ime"
    )

    "dictionary-candidates.json" -> expected.let { body ->
      val before = body.getJSONObject("before")
      val application = body.optJSONObject("application")
      PressayWirePayloads.dictionaryCandidates(
        body.getString("requestId"),
        body.getString("insertedText"),
        before.getString("fullFieldContent"),
        body.getJSONObject("after").getString("fullFieldContent"),
        application?.getString("name"),
        application?.getString("identifier")
      )
    }

    "commands-create.json" -> PressayWirePayloads.command(
      expected.getString("requestId"),
      expected.getString("text"),
      expected.getString("instruction"),
      expected.getJSONArray("vocabulary"),
      expected.getString("displayLocale")
    )

    "ws-start.json", "ws-segmented-start-resume.json" -> expected.getJSONObject("config").let { config ->
      val base = PressayWirePayloads.startConfig(
        config.getString("outputLanguage"),
        config.getJSONArray("spokenLanguages"),
        config.getJSONArray("vocabulary"),
        config.getString("mode"),
        config.optJSONObject("context"),
        config.optString("displayLocale").ifBlank { null }
      )
      val resume = config.optJSONObject("resume")?.let {
        PressaySegmentedSnapshot(it.getString("formattedText"), it.getInt("acceptedRawChars"), "")
      }
      PressayWirePayloads.start(base, segmented = name == "ws-segmented-start-resume.json", resume = resume)
    }

    "ws-transcript-partial.json", "ws-transcript-final.json", "ws-transcript-final-with-language.json", "ws-segmented-transcript-final.json" ->
      PressayWirePayloads.transcript(
        expected.getString("type"),
        expected.getString("text"),
        expected.optString("language").ifBlank { null },
        if (expected.has("startMs")) expected.getDouble("startMs") else null,
        if (expected.has("endMs")) expected.getDouble("endMs") else null
      )

    "ws-stop.json" -> PressayWirePayloads.stop()

    "ws-recording-stopped.json" -> PressayWirePayloads.recordingStopped()

    "ws-segmented-stop-deadline.json" -> PressayWirePayloads.stop(segmented = true, deadlineTail = expected.getString("pendingText"))

    "ws-segmented-stop-finalized.json" -> PressayWirePayloads.stop(segmented = true)

    "ws-asr-started.json" -> PressayWirePayloads.asrStarted()

    "ws-cancel.json" -> PressayWirePayloads.cancel()

    else -> error("没有 serializer case：$name")
  }

  private fun JSONArray.strings(): List<String> = (0 until length()).map { index -> getString(index) }

  private fun canonical(value: Any?): String = when (value) {
    is JSONObject -> value.keys().asSequence().sorted()
      .joinToString(prefix = "{", postfix = "}") { key -> "${JSONObject.quote(key)}:${canonical(value.get(key))}" }

    is JSONArray -> (0 until value.length())
      .joinToString(prefix = "[", postfix = "]") { index -> canonical(value.get(index)) }

    is String -> JSONObject.quote(value)

    is Number -> JSONObject.numberToString(value)

    JSONObject.NULL, null -> "null"

    else -> value.toString()
  }
}
