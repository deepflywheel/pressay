package com.deepflywheel.pressay

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Dictionary usage lines of delivered runs (same hit rule as contracts `countDictionaryHitsWithoutSegmenter`). */
class PressayDictionaryUsageTest {
  private val usedAt = "2026-09-04T08:00:10.000Z"

  @Test
  fun 中文词条在送达文本中出现时按字边界计入每次命中() {
    val hits = PressayDictionaryUsage.countHits("深度飞轮的飞轮转起来了。", listOf("飞轮", "深度飞轮"))
    assertEquals(mapOf("飞轮" to 2, "深度飞轮" to 1), hits)
  }

  @Test
  fun 拉丁词条只出现在更长单词内部时不计命中且忽略大小写() {
    val hits = PressayDictionaryUsage.countHits("Pressay works. Pressays do not, deep flywheel!", listOf("Pressay", "Deep Flywheel", "press"))
    assertEquals(mapOf("Pressay" to 1, "Deep Flywheel" to 1), hits)
  }

  @Test
  fun 中英混排且文本需NFKC归一化时各词条照常命中() {
    val hits = PressayDictionaryUsage.countHits("今天用Ｐｒｅｓｓａｙ写了飞轮周报", listOf("Pressay", "飞轮"))
    assertEquals(mapOf("Pressay" to 1, "飞轮" to 1), hits)
    // Same expectations as contracts `countDictionaryHitsWithoutSegmenter` on these inputs.
    assertEquals(
      mapOf("カタカナ" to 1, "ひらがな" to 1, "テスト" to 1),
      PressayDictionaryUsage.countHits("カタカナとひらがなのテスト", listOf("カタカナ", "ひらがな", "テスト"))
    )
    assertEquals(
      mapOf("café" to 2, "naïve" to 1),
      PressayDictionaryUsage.countHits("café naïve café", listOf("café", "naïve", "caf"))
    )
    assertEquals(mapOf(" 周报 " to 1), PressayDictionaryUsage.countHits("飞轮周报", listOf(" 周报 ")))
  }

  @Test
  fun 送达文本没有命中任何词条时不产生使用行() {
    val usage = PressayDictionaryUsage()
    assertNull(usage.line("run-1", "今天天气不错", listOf("飞轮", "Pressay"), usedAt))
    assertNull(usage.line("run-1", "飞轮", emptyList(), usedAt))
    // A run without a hit is not marked as recorded: its ID stays free.
    assertNotNull(usage.line("run-1", "飞轮", listOf("飞轮"), usedAt))
  }

  @Test
  fun 同一任务重复送达回调时只产生一行使用记录() {
    val usage = PressayDictionaryUsage()
    assertNotNull(usage.line("run-1", "飞轮", listOf("飞轮"), usedAt))
    assertNull(usage.line("run-1", "飞轮飞轮", listOf("飞轮"), usedAt))
    assertNotNull(usage.line("run-2", "飞轮", listOf("飞轮"), usedAt))
    usage.clear()
    assertNotNull(usage.line("run-1", "飞轮", listOf("飞轮"), usedAt))
  }

  @Test
  fun 有命中时序列化行符合使用行结构且不含送达正文() {
    val text = "Pressay 把深度飞轮写进了飞轮周报"
    val raw = PressayDictionaryUsage().line("run-42", text, listOf("飞轮", "Pressay", "不存在"), usedAt)!!
    val line = JSONObject(raw)
    assertEquals(setOf("op", "id", "words", "usedAt"), line.keys().asSequence().toSet())
    assertEquals("use", line.getString("op"))
    assertEquals("run-42", line.getString("id"))
    assertEquals(usedAt, line.getString("usedAt"))
    val words = line.getJSONArray("words")
    assertEquals(2, words.length())
    assertEquals("飞轮", words.getJSONObject(0).getString("word"))
    assertEquals(2, words.getJSONObject(0).getInt("count"))
    assertEquals("Pressay", words.getJSONObject(1).getString("word"))
    assertEquals(1, words.getJSONObject(1).getInt("count"))
    assertFalse(raw.contains(text))
    assertFalse(raw.contains("\n"))
  }

  @Test
  fun 任务ID为空或超过64个字符时不产生使用行() {
    val usage = PressayDictionaryUsage()
    assertNull(usage.line("", "飞轮", listOf("飞轮"), usedAt))
    assertNull(usage.line("x".repeat(65), "飞轮", listOf("飞轮"), usedAt))
    assertNotNull(usage.line("x".repeat(64), "飞轮", listOf("飞轮"), usedAt))
  }

  @Test
  fun 单个词条命中超过1000次时计数截断为1000() {
    val raw = PressayDictionaryUsage().line("run-1", "飞".repeat(1200), listOf("飞"), usedAt)!!
    assertEquals(1000, JSONObject(raw).getJSONArray("words").getJSONObject(0).getInt("count"))
  }

  @Test
  fun 注入词表取出每项的词形并跳过空词形() {
    val vocabulary = JSONArray()
      .put(JSONObject().put("word", "飞轮").put("heardAs", JSONArray()))
      .put(JSONObject().put("heardAs", JSONArray()))
      .put(JSONObject().put("word", "Pressay").put("heardAs", JSONArray().put("press say")))
    assertEquals(listOf("飞轮", "Pressay"), PressayDictionaryUsage.terms(vocabulary))
    assertTrue(PressayDictionaryUsage.terms(JSONArray()).isEmpty())
  }
}
