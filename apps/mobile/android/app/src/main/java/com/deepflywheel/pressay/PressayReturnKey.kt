package com.deepflywheel.pressay

import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection

/** 标签与点击共用宿主动作，禁止回车触发动作时只写入换行。 */
internal enum class PressayReturnKey(val label: String, private val action: Int? = null) {
  NEWLINE("return"),
  GO("go", EditorInfo.IME_ACTION_GO),
  NEXT("next", EditorInfo.IME_ACTION_NEXT),
  SEARCH("search", EditorInfo.IME_ACTION_SEARCH),
  SEND("send", EditorInfo.IME_ACTION_SEND),
  DONE("done", EditorInfo.IME_ACTION_DONE);

  fun perform(connection: InputConnection) {
    if (action == null) connection.commitText("\n", 1)
    else connection.performEditorAction(action)
  }

  companion object {
    fun from(options: Int?): PressayReturnKey {
      if (options == null || options and EditorInfo.IME_FLAG_NO_ENTER_ACTION != 0) return NEWLINE
      val action = options and EditorInfo.IME_MASK_ACTION
      return entries.firstOrNull { it.action == action } ?: NEWLINE
    }
  }
}
