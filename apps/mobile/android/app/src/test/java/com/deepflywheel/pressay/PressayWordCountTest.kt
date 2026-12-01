package com.deepflywheel.pressay

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Test

class PressayWordCountTest {
  @Test fun 每项countWords测试用例均通过() {
    val path = System.getProperty("pressay.wordCountFixtures") ?: error("缺少 pressay.wordCountFixtures")
    val failures = wordCountFixtureMismatches(File(path).readText())
    assertEquals("夹具不一致：\n" + failures.joinToString("\n"), emptyList<String>(), failures)
  }
}
