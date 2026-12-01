package com.deepflywheel.pressay

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

/** Condition for releasing the guided exercise: Only recognize the input made in the input boxes of this App. */
class PressayKeyboardRunBrokerTest {
  private val own = "com.deepflywheel.pressay.qa"

  @After fun detach() = PressayKeyboardRunBroker.detach()

  @Test fun 仅插入到应用自身字段的测试执行于主应用() {
    val received = mutableListOf<PressayRunMode>()
    PressayKeyboardRunBroker.attach { received += it }
    PressayKeyboardRunBroker.inserted(own, "com.tencent.mm", PressayRunMode.DICTATION)
    PressayKeyboardRunBroker.inserted(own, null, PressayRunMode.DICTATION)
    PressayKeyboardRunBroker.inserted(own, own, PressayRunMode.DICTATION)
    PressayKeyboardRunBroker.inserted(own, own, PressayRunMode.COMMAND)
    assertEquals(listOf(PressayRunMode.DICTATION, PressayRunMode.COMMAND), received)
  }

  @Test fun 无任务待处理主应用未监听() {
    PressayKeyboardRunBroker.inserted(own, own, PressayRunMode.DICTATION)
    val received = mutableListOf<PressayRunMode>()
    PressayKeyboardRunBroker.attach { received += it }
    assertEquals(emptyList<PressayRunMode>(), received)
    PressayKeyboardRunBroker.detach()
    PressayKeyboardRunBroker.inserted(own, own, PressayRunMode.COMMAND)
    assertEquals(emptyList<PressayRunMode>(), received)
  }
}
