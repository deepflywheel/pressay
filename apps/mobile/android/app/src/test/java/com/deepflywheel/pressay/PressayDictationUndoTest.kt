package com.deepflywheel.pressay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PressayDictationUndoTest {
  private fun recorded(text: String = "你好世界"): PressayDictationUndo = PressayDictationUndo().apply { recorded(text) }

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
    assertEquals(4, undo.undo("前文。你好世界", ""))
    assertEquals("redo", undo.edit)
    assertEquals("你好世界", undo.redo("前文。", null))
    assertEquals("undo", undo.edit)
    assertEquals(4, undo.undo("前文。你好世界", null))
  }

  @Test
  fun 按UTF16长度删除表情() {
    val undo = recorded("好👍")
    assertEquals(3, undo.undo("好👍", null))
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
    assertEquals(4, undo.undo((prefix + "你好世界").takeLast(undo.undoWindow()), null))
    assertEquals("你好世界", undo.redo(prefix.takeLast(PressayDictationUndo.ANCHOR_CHARS), null))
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
