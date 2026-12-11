package com.deepflywheel.pressay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PressayDictationUndoTest {
  private fun recorded(text: String = "你好世界", removed: String = ""): PressayDictationUndo =
    PressayDictationUndo().apply { recorded(text, removed) }

  @Test
  fun 没有口述时没有撤销键() {
    val undo = PressayDictationUndo()
    assertNull(undo.edit)
    assertNull(undo.undo("任何文字", null))
    assertFalse(undo.clear())
  }

  @Test
  fun 口述写入后可撤销_撤销后可重做_重做后可再撤销() {
    val undo = recorded()
    assertEquals("undo", undo.edit)
    assertEquals(PressayUndoStep(4, ""), undo.undo("前文。你好世界", ""))
    assertEquals("redo", undo.edit)
    assertEquals(PressayUndoStep(0, "你好世界"), undo.redo("前文。", null))
    assertEquals("undo", undo.edit)
    assertEquals(PressayUndoStep(4, ""), undo.undo("前文。你好世界", null))
  }

  @Test
  fun 指令改写后撤销放回原文_重做再写回结果() {
    val undo = recorded("Meet at nine.", "九点集合。")
    assertEquals("undo", undo.edit)
    assertEquals(PressayUndoStep("Meet at nine.".length, "九点集合。"), undo.undo("前文\nMeet at nine.", null))
    assertEquals("redo", undo.edit)
    assertEquals(PressayUndoStep("九点集合。".length, "Meet at nine."), undo.redo("前文\n九点集合。", null))
    assertEquals("undo", undo.edit)
  }

  @Test
  fun 指令改写撤销后原文被改动则不重做() {
    val undo = recorded("Meet at nine.", "九点集合。")
    undo.undo("前文\nMeet at nine.", null)
    assertNull(undo.redo("前文\n九点集合！", null))
    assertNull(undo.edit)
  }

  @Test
  fun 空行回退选中的段落带着空行写回_撤销也带着空行() {
    // The range "上一行" plus the gap "\n\n" was replaced with "Line above" plus the same gap.
    val undo = recorded("Line above\n\n", "上一行\n\n")
    assertEquals(PressayUndoStep("Line above\n\n".length, "上一行\n\n"), undo.undo("开头\nLine above\n\n", null))
    assertEquals(PressayUndoStep("上一行\n\n".length, "Line above\n\n"), undo.redo("开头\n上一行\n\n", null))
  }

  @Test
  fun 按UTF16长度删除表情() {
    val undo = recorded("好👍")
    assertEquals(PressayUndoStep(3, ""), undo.undo("好👍", null))
  }

  @Test
  fun 光标前不是那次写入的文字时不动宿主并收起按键() {
    val undo = recorded()
    assertNull(undo.undo("你好世界！", null))
    assertNull(undo.edit)
  }

  @Test
  fun 有选区时不撤销() {
    val undo = recorded()
    assertNull(undo.undo("你好世界", "世界"))
    assertNull(undo.edit)
  }

  @Test
  fun 读不到光标前文字时不撤销() {
    val undo = recorded()
    assertNull(undo.undo(null, null))
    assertNull(undo.edit)
  }

  @Test
  fun 撤销后宿主被改动则不重做() {
    val undo = recorded()
    undo.undo("前文。你好世界", null)
    assertNull(undo.redo("前文。改了", null))
    assertNull(undo.edit)
  }

  @Test
  fun 撤销后光标移走则不重做() {
    val undo = recorded()
    undo.undo("你好世界", null)
    // Undo left the cursor at the start of the field; anything before the cursor now means it moved.
    assertNull(undo.redo("别处", null))
  }

  @Test
  fun 长文只比对光标前有限窗口() {
    val prefix = "字".repeat(5000)
    val undo = recorded()
    // Room for the whitespace a host adds, on top of the text and the anchor.
    assertEquals(4 * 4 + 1024 + PressayDictationUndo.ANCHOR_CHARS, undo.undoWindow())
    // The host returns only the window asked for.
    assertEquals(PressayUndoStep(4, ""), undo.undo((prefix + "你好世界").takeLast(undo.undoWindow()), null))
    assertEquals(1024 + PressayDictationUndo.ANCHOR_CHARS, undo.redoWindow())
    assertEquals(PressayUndoStep(0, "你好世界"), undo.redo(prefix.takeLast(undo.redoWindow()), null))
  }

  @Test
  fun 宿主改写了换行仍可撤销_按宿主实际长度删除() {
    // A web editor (ColorOS Notes) stores each paragraph break its own way.
    val undo = recorded("第一段。\n\n第二段。", "原文")
    val host = "前文。\n第一段。\n\n\n\n第二段。"
    assertEquals(PressayUndoStep("第一段。\n\n\n\n第二段。".length, "原文"), undo.undo(host, null))
    assertEquals("redo", undo.edit)
  }

  @Test
  fun 宿主把换行换成别的空白或零宽字符仍可撤销() {
    val undo = recorded("第一段。\n第二段。")
    assertEquals(PressayUndoStep("第一段。\r\n\u200B第二段。".length, ""), undo.undo("第一段。\r\n\u200B第二段。", null))
  }

  @Test
  fun 撤销放回的原文被宿主改写了换行仍可重做() {
    val undo = recorded("One.\n\nTwo.", "一。\n\n二。")
    undo.undo("前文\nOne.\n\nTwo.", null)
    assertEquals(PressayUndoStep("一。\n\n\n二。".length, "One.\n\nTwo."), undo.redo("前文\n一。\n\n\n二。", null))
    assertEquals("undo", undo.edit)
  }

  @Test
  fun 宿主读回的换行成倍时_放回的原文按倍数还原换行() {
    // ColorOS Notes reports two line feeds per one written; the material was read from it, so it is doubled too.
    val undo = recorded("One.\n\nTwo.\n\nThree.", "一。\n\n\n\n二。\n\n\n\n三。")
    val host = "One.\n\n\n\nTwo.\n\n\n\nThree."
    assertEquals(PressayUndoStep(host.length, "一。\n\n二。\n\n三。"), undo.undo(host, null))
    // Redo compares whitespace aside, so the host doubling what undo wrote does not matter.
    assertEquals(
      PressayUndoStep("一。\n\n\n\n二。\n\n\n\n三。".length, "One.\n\nTwo.\n\nThree."),
      undo.redo("一。\n\n\n\n二。\n\n\n\n三。", null)
    )
  }

  @Test
  fun 换行倍数不一致或写入没有换行时原样放回原文() {
    assertEquals(1, PressayDictationUndo.breakScale("a\n\nb\n\n\nc", "a\nb\nc"))
    assertEquals(1, PressayDictationUndo.breakScale("abc", "abc"))
    assertEquals(1, PressayDictationUndo.breakScale("a\nb", "a\nb"))
    assertEquals(2, PressayDictationUndo.breakScale("a\n\nb\n\n\n\nc", "a\nb\n\nc"))
    // A run that is not a whole multiple is left as read.
    assertEquals("a\nb\n\n\nc", PressayDictationUndo.unscaled("a\n\nb\n\n\nc", 2))
    val undo = recorded("Meet at nine.", "九点\n\n集合。")
    assertEquals(PressayUndoStep("Meet at nine.".length, "九点\n\n集合。"), undo.undo("Meet at nine.", null))
  }

  @Test
  fun 文字内容不同时空白再像也不撤销() {
    val undo = recorded("第一段。\n\n第二段。")
    assertNull(undo.undo("第一段。\n\n第三段。", null))
    assertNull(undo.edit)
  }

  @Test
  fun 写入以文字结尾时光标前多出空白即视为宿主已变() {
    val undo = recorded()
    assertNull(undo.undo("你好世界\n", null))
    assertNull(undo.edit)
  }

  @Test
  fun 写入带首尾空白时连同宿主留下的空白一起删_但不多删前文的空白() {
    val undo = recorded(" hello ")
    // The host kept one leading space of the write; the space before it belongs to the text before.
    assertEquals(PressayUndoStep(" hello ".length, ""), undo.undo("word  hello ", null))
    val trimmed = recorded(" hello")
    assertEquals(PressayUndoStep("hello".length, ""), trimmed.undo("wordhello", null))
  }

  @Test
  fun 纯空白的写入按原样比对() {
    val undo = recorded("\n")
    assertEquals(PressayUndoStep(1, ""), undo.undo("前文\n", null))
    assertNull(recorded("\n").undo("前文 ", null))
  }

  @Test
  fun 新的口述替换旧的_清空后无可撤销() {
    val undo = recorded("第一段")
    undo.recorded("第二段")
    assertNull(undo.undo("第一段", null))
    undo.recorded("第三段")
    assertTrue(undo.clear())
    assertNull(undo.edit)
  }

  @Test
  fun 空结果不产生撤销() {
    val undo = recorded("")
    assertNull(undo.edit)
  }
}
