package com.deepflywheel.pressay

import java.util.UUID
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PressayPlayCancellationTest {
  @get:Rule
  val temporary = TemporaryFolder()

  @Test
  fun Google购买未启动标记在重启后仍可补报且换号和旧会话不能误删() {
    val store = PressayStore(temporary.newFolder())
    fun signIn(owner: String, token: String) {
      store.authFile.writeText("""{"userId":"$owner","session":{"accessToken":"$token"}}""")
    }
    val id = UUID.randomUUID().toString()
    signIn("a", "first")
    PressayPlayCancellation(store).remember("first", id)
    val journal = PressayPlayCancellation(store)
    assertEquals(id, journal.read("first"))
    signIn("b", "second")
    assertNull(journal.read("second"))
    assertTrue(runCatching { journal.clear("first", id) }.isFailure)
    assertFalse(journal.clear("second", id))
    signIn("a", "third")
    assertEquals(id, journal.read("third"))
    assertFalse(journal.clear("third", UUID.randomUUID().toString()))
    assertTrue(journal.clear("third", id))
    assertNull(journal.read("third"))
    journal.remember("third", id)
    assertTrue(store.writeAtomic(store.pendingDeletionFile("a"), "{}"))
    assertTrue(runCatching { journal.read("third") }.isFailure)
    store.deleteConfirmedAccountData("a")
    signIn("a", "fourth")
    assertNull(journal.read("fourth"))
  }
}
