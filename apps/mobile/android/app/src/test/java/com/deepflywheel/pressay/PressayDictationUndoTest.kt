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
    assertEquals(undo.undoWindow(), "Meet at nine.".length + PressayDictationUndo.ANCHOR_CHARS)
    assertEquals(PressayUndoStep("Meet at nine.".length, "九点集合。"), undo.undo("前文\nMeet at nine.", null))
    assertEquals("redo", undo.edit)
    assertEquals(undo.redoWindow(), "九点集合。".length + PressayDictationUndo.ANCHOR_CHARS)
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
  fun 长文只比对光标前固定窗口() {
    val prefix = "字".repeat(200)
    val undo = recorded()
    assertEquals(PressayDictationUndo.ANCHOR_CHARS + 4, undo.undoWindow())
    // The host returns only the window asked for.
    assertEquals(PressayUndoStep(4, ""), undo.undo((prefix + "你好世界").takeLast(undo.undoWindow()), null))
    assertEquals(PressayDictationUndo.ANCHOR_CHARS, undo.redoWindow())
    assertEquals(PressayUndoStep(0, "你好世界"), undo.redo(prefix.takeLast(undo.redoWindow()), null))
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
