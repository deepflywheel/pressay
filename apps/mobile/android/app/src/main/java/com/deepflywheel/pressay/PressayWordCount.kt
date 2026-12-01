package com.deepflywheel.pressay

internal object PressayWordCount {
  init {
    System.loadLibrary("pressay_word_count")
  }

  fun count(text: String): Int {
    val result = countNative(text)
    check(result >= 0) { "Pressay 字数计量核心失败" }
    return result
  }

  private external fun countNative(text: String): Int
}
