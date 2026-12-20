package com.deepflywheel.pressay

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PressayVersionPolicyTest {
  @Test fun 登录变更只通知仍在监听的键盘() {
    var calls = 0
    val listener: () -> Unit = { calls++ }
    PressayVersionPolicy.observeInvalidations(listener)
    try {
      PressayVersionPolicy.notifySessionChanged()
      assertEquals(1, calls)
    } finally {
      PressayVersionPolicy.removeInvalidations(listener)
    }
    PressayVersionPolicy.notifySessionChanged()
    assertEquals(1, calls)
  }

  private fun policy(minimum: String, recommended: String): JSONObject = JSONObject()
    .put("minimumVersion", minimum)
    .put("recommendedVersion", recommended)

  @Test
  fun 最低版本和推荐版本相等时允许配置() {
    assertTrue(PressayVersionPolicy.validLines(policy("1.2.0", "1.2.0")))
  }

  @Test
  fun 按数值比较各版本号分段() {
    assertTrue(PressayVersionPolicy.validLines(policy("1.9.99", "1.10.0")))
  }

  @Test
  fun 比较大于原生整数的版本段块() {
    assertTrue(PressayVersionPolicy.validLines(policy("1.99999999999999999999.1", "1.100000000000000000000.0")))
  }

  @Test
  fun 拒绝推荐版本低于最低版本() {
    assertFalse(PressayVersionPolicy.validLines(policy("1.10.0", "1.9.99")))
  }

  @Test
  fun 拒绝带前导零的最小版本() {
    assertFalse(PressayVersionPolicy.validLines(policy("1.02.0", "1.2.0")))
  }

  @Test
  fun 拒绝缺少推荐版本() {
    assertFalse(PressayVersionPolicy.validLines(policy("1.2.0", "")))
  }
}
