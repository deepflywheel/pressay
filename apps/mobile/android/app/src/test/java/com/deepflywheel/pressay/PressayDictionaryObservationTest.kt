package com.deepflywheel.pressay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Directly written observation window pure logic. */
class PressayDictionaryObservationTest {
  @Test
  fun 受限快照保留选择和最近上下文() {
    assertEquals(
      "前".repeat(5000) + "选" + "后".repeat(5000),
      PressayDictionaryObservation.snapshot("前".repeat(25000), "选", "后".repeat(25000))
    )
    assertNull(PressayDictionaryObservation.snapshot("", "选".repeat(5001), ""))
    assertEquals(5000, PressayDictionaryObservation.snapshot("", "选".repeat(5000), "")!!.length)
    assertEquals("字".repeat(9998), PressayDictionaryObservation.snapshot("😀" + "字".repeat(4999), "", "字".repeat(4999) + "😀"))
  }

  private val inserted = "今天中国人民共和过成立了"

  @Test
  fun 仅当字段包含插入文本时才打开() {
    assertNull(PressayDictionaryObservation.open(inserted, "别的内容", 0L))
    assertNull(PressayDictionaryObservation.open(inserted, "x".repeat(20_001) + inserted, 0L))
    val opened = PressayDictionaryObservation.open(inserted, "记录：$inserted", 0L)
    assertNotNull(opened)
    val session = opened!!
    assertEquals(PressayDictionaryObservation.Outcome.NOT_MODIFIED, session.outcome())
    // Host rewriting of line breaks and filling zero-width characters does not count as an omission, nor does it count as user modification (same standard as desktop).
    val relaid = PressayDictionaryObservation.open("第一段\n第二段", "前文第一段\r\n\u200B第二段", 0L)
    assertNotNull(relaid)
    assertEquals(PressayDictionaryObservation.Outcome.NOT_MODIFIED, relaid!!.outcome())
  }

  @Test
  fun 空闲定时器在每次编辑或上传时重置并进行小的修正() {
    val session = PressayDictionaryObservation.open(inserted, "记录：$inserted", 0L)!!
    assertFalse(session.observe("记录：$inserted", 14_000L))
    assertFalse(session.observe("记录：今天中国人民共和国成立了", 14_500L))
    assertFalse(session.observe("记录：今天中国人民共和国成立了", 29_000L))
    assertTrue(session.observe("记录：今天中国人民共和国成立了", 29_500L))
    assertEquals(PressayDictionaryObservation.Outcome.UPLOAD, session.outcome())
  }

  @Test
  fun 口述后纠正一字再切入密码框时丢弃整个学词窗口而普通换框仍提交纠正() {
    val session = PressayDictionaryObservation.open(inserted, "记录：$inserted", 0L)!!
    session.observe("记录：今天中华人民共和国成立了", 1_000L)
    assertEquals(PressayDictionaryObservation.Outcome.DISCARDED, session.outcome(secureInput = true))
    assertEquals(PressayDictionaryObservation.Outcome.UPLOAD, session.outcome(secureInput = false))
  }

  @Test
  fun 大修改从未上传() {
    val original = "记录：今天中国人民共和过成立了，我们讨论了定位。"
    assertTrue(PressayDictionaryObservation.analyze(original, "记录：").isLargeModify)
    assertFalse(PressayDictionaryObservation.analyze(original, "记录：今天中国人民共和国成立了，我们讨论了定位。").isLargeModify)
    assertTrue(PressayDictionaryObservation.analyze(original, "完全另写了一段与原来毫无关系的文字并且更长一些以避开长度判据。").isLargeModify)
    val rewritten = PressayDictionaryObservation.open(inserted, inserted, 0L)!!
    rewritten.observe("完全另写了一段与原来毫无关系的文字并且更长一些以避开长度判据。", 1L)
    assertEquals(PressayDictionaryObservation.Outcome.LARGE_MODIFY, rewritten.outcome())
  }

  @Test
  fun 清除失败采样集于最后有效快照() {
    // Neither clearing nor sampling failures will result in a snapshot being written (IME only closes the window): If sending or reading after the modification fails, the modified snapshot will still be reported.
    val session = PressayDictionaryObservation.open(inserted, "记录：$inserted", 0L)!!
    session.observe("记录：今天中国人民共和国成立了", 1_000L)
    assertEquals("记录：今天中国人民共和国成立了", session.lastContent)
    assertEquals(PressayDictionaryObservation.Outcome.UPLOAD, session.outcome())
  }
}
