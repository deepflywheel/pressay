package com.deepflywheel.pressay

import android.app.Activity
import android.os.Bundle
import android.view.WindowManager
import android.widget.EditText

/** productionQa-only host: Provide the real Pressay IME with a writable InputConnection that belongs to the isolated QA App. */
class PressayImeHostActivity : Activity() {
  lateinit var editor: EditText
    private set

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE)
    editor = EditText(this).apply {
      hint = "Pressay IME probe"
      isSingleLine = true
    }
    setContentView(editor)
    editor.requestFocus()
  }
}
