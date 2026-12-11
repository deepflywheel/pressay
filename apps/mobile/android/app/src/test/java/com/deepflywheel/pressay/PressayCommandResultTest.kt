package com.deepflywheel.pressay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Successful command answers are read with the shared schema's rules; malformed ones never reach the host. */
class PressayCommandResultTest {
  private fun parse(body: String, selection: String = "原文") = PressayRewriteClient.parseResult(body, "req-1", selection)

  @Test
  fun 有效响应按交付意图返回() {
    assertEquals(
      PressayRewriteClient.RewriteResult("译文", 2, PressayCommandDelivery.REPLACE),
      parse("""{"requestId":"req-1","text":"译文","wordCount":2,"delivery":"replace"}""")
    )
    assertEquals(
      PressayRewriteClient.RewriteResult("新正文", 0, PressayCommandDelivery.INSERT),
      parse("""{"requestId":"req-1","text":"新正文","wordCount":0,"delivery":"insert"}""", selection = "")
    )
  }

  @Test
  fun 缺字段或类型错误的响应一律拒绝() {
    val rejected = listOf(
      """{"text":"译文","wordCount":2,"delivery":"replace"}""",
      """{"requestId":"other","text":"译文","wordCount":2,"delivery":"replace"}""",
      """{"requestId":"req-1","text":"译文","delivery":"replace"}""",
      """{"requestId":"req-1","text":"译文","wordCount":"2","delivery":"replace"}""",
      """{"requestId":"req-1","text":"译文","wordCount":-1,"delivery":"replace"}""",
      """{"requestId":"req-1","text":"译文","wordCount":1.5,"delivery":"replace"}""",
      """{"requestId":"req-1","text":7,"wordCount":2,"delivery":"replace"}""",
      """{"requestId":"req-1","text":"  ","wordCount":0,"delivery":"replace"}""",
      """{"requestId":"req-1","text":"译文","wordCount":2}""",
      """{"requestId":"req-1","text":"译文","wordCount":2,"delivery":"append"}""",
      "not json"
    )
    for (body in rejected) assertNull(body, parse(body))
  }

  @Test
  fun 无选区却返回replace时拒绝() {
    assertNull(parse("""{"requestId":"req-1","text":"译文","wordCount":2,"delivery":"replace"}""", selection = ""))
  }
}
