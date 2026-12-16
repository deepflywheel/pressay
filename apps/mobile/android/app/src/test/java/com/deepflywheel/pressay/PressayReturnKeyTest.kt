package com.deepflywheel.pressay

import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Test

class PressayReturnKeyTest {
  private fun assertKey(options: Int?, label: String, expected: Pair<String, List<Any?>>) {
    val calls = mutableListOf<Pair<String, List<Any?>>>()
    val connection = Proxy.newProxyInstance(
      InputConnection::class.java.classLoader,
      arrayOf(InputConnection::class.java),
    ) { _, method, args ->
      calls.add(method.name to args.orEmpty().toList())
      true
    } as InputConnection
    val key = PressayReturnKey.from(options)
    assertEquals(label, key.label)
    key.perform(connection)
    assertEquals("imeOptions=$options", listOf(expected), calls)
  }

  @Test
  fun 宿主声明发送但禁止回车触发动作时显示换行且只插入一次换行() {
    val options = EditorInfo.IME_ACTION_SEND or EditorInfo.IME_FLAG_NO_ENTER_ACTION
    assertKey(options, "return", "commitText" to listOf("\n", 1))
  }

  @Test
  fun 宿主未指定动作或明确无动作时显示换行且只插入一次换行() {
    for (options in listOf(null, EditorInfo.IME_ACTION_UNSPECIFIED, EditorInfo.IME_ACTION_NONE)) {
      assertKey(options, "return", "commitText" to listOf("\n", 1))
    }
  }

  @Test
  fun 宿主指定未映射的上一项动作时回落为换行键且只插入一次换行() {
    assertKey(EditorInfo.IME_ACTION_PREVIOUS, "return", "commitText" to listOf("\n", 1))
  }

  @Test
  fun 宿主允许回车触发已支持的动作时显示对应标签且仅执行该动作() {
    for ((action, label) in listOf(
      EditorInfo.IME_ACTION_GO to "go",
      EditorInfo.IME_ACTION_NEXT to "next",
      EditorInfo.IME_ACTION_SEARCH to "search",
      EditorInfo.IME_ACTION_SEND to "send",
      EditorInfo.IME_ACTION_DONE to "done",
    )) {
      assertKey(action or EditorInfo.IME_FLAG_NO_FULLSCREEN, label, "performEditorAction" to listOf(action))
    }
  }
}
