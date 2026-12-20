package com.deepflywheel.pressay

import android.view.inputmethod.InputConnection
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PressayRewriteRangeCommitTest {
  private val range = PressayRewriteRange("原文", 1, 1)
  private var text = "原文"
  private var selection = 1 to 1
  private var ended = false
  private val writes = mutableListOf<String>()

  private fun connection(accept: () -> Boolean) = Proxy.newProxyInstance(
    javaClass.classLoader,
    arrayOf(InputConnection::class.java)
  ) { _, method, args ->
    when (method.name) {
      "beginBatchEdit" -> true

      "setSelection" -> {
        selection = (args[0] as Int) to (args[1] as Int)
        true
      }

      "commitText" -> {
        writes.add(method.name)
        accept().also { if (it) text = text.replaceRange(selection.first, selection.second, args[0].toString()) }
      }

      "endBatchEdit" -> {
        ended = true
        false
      }

      else -> error("Unexpected editor call: ${method.name}")
    }
  } as InputConnection

  @Test fun 全文改写返回前首字被选中时不扩大选区也不提交() {
    selection = 0 to 1
    assertFalse(replaceRewriteRange(connection { true }, range.copy(before = 0), 0, 1, "新文") { true })
    assertEquals(0 to 1, selection)
    assertTrue(writes.isEmpty())
    assertEquals("原文", text)
  }

  @Test fun 无空白原文改写时宿主拒绝提交仍保留原文() {
    assertFalse(replaceRewriteRange(connection { false }, range, 1, 1, "新文") { true })
    assertEquals("原文", text)
    assertEquals(listOf("commitText"), writes)
    assertTrue(ended)
  }

  @Test fun 选中后连接失效也保留原文并结束批处理() {
    assertFalse(replaceRewriteRange(connection { error("disconnected") }, range, 1, 1, "新文") { true })
    assertEquals("原文", text)
    assertTrue(ended)
  }

  @Test fun 选中后读取结果不匹配时不提交() {
    assertFalse(replaceRewriteRange(connection { true }, range, 1, 1, "新文") { false })
    assertTrue(writes.isEmpty())
    assertEquals("原文", text)
  }

  @Test fun 原文首尾空白不被替换且只提交一次() {
    text = " 原文 "
    val padded = range.copy(before = 2, after = 2, lead = " ", gap = " ")
    assertTrue(replaceRewriteRange(connection { true }, padded, 2, 2, "新文") { selection == (1 to 3) })
    assertEquals(" 新文 ", text)
    assertEquals(listOf("commitText"), writes)
    assertTrue(ended)
  }
}
