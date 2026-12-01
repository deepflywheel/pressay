package com.deepflywheel.pressay

import java.io.File
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Test

class NotificationSchedulerTest {
  @Test fun 共享场景() {
    val cases = JSONArray(File(requireNotNull(System.getProperty("pressay.notificationFixtures"))).readText())
    for (index in 0 until cases.length()) {
      val scenario = cases.getJSONObject(index)
      val scheduler = PressayNotificationScheduler<String>()
      val tokens = mutableMapOf<String, Int>()
      val events = scenario.getJSONArray("events")
      for (step in 0 until events.length()) {
        val event = events.getJSONObject(step)
        val now = event.getLong("at")
        scheduler.advance(now)
        when (event.getString("op")) {
          "post" -> {
            val content = event.getString("content")
            tokens[content] = scheduler.post(
              event.getString("key"),
              event.getBoolean("fifo"),
              event.getInt("priority"),
              if (event.isNull("duration")) null else event.getLong("duration"),
              content,
              now
            )
          }

          "remove" -> scheduler.remove(event.getString("key"), now)

          "removeToken" -> scheduler.remove(tokens.getValue(event.getString("token")), now)

          "update" -> {
            val key = event.getString("key")
            val token = scheduler.entry(key)!!.id
            check(scheduler.update(key, event.getString("content"), now))
            assertEquals(token, scheduler.entry(key)?.id)
          }

          "visible" -> scheduler.setVisible(event.getBoolean("visible"), now)

          "clear" -> scheduler.clear(now)

          "tick" -> Unit

          else -> error("未知通知测试事件")
        }
        assertEquals("${scenario.getString("name")} @ $now", if (event.isNull("expected")) null else event.getString("expected"), scheduler.current?.content)
      }
    }
  }
}
