package com.deepflywheel.pressay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

/** Contract image for speech.continuation-retry-reuses-request-id on Android: The same continuation ticket's retry and reuse requestId, starting over after ticket replacement. */
class PressayContinuationRequestIdsTest {
  @Test
  fun 重试一次继续使用请求ID() {
    var next = 0
    val ids = PressayContinuationRequestIds { "id-${next++}" }
    val first = ids.idFor("continuation-ticket-0")
    assertEquals(first, ids.idFor("continuation-ticket-0"))
    val second = ids.idFor("continuation-ticket-1")
    assertNotEquals(first, second)
    assertEquals(second, ids.idFor("continuation-ticket-1"))
    ids.reset()
    assertNotEquals(first, ids.idFor("continuation-ticket-0"))
  }
}
