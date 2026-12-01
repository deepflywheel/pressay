package com.deepflywheel.pressay

import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Keyboard-side account library queue (writing, ime: does not block the main thread).
 * The account library operates in a serial manner in the background, maintaining the order of submission; both results and exceptions are returned to the main executor.
 */
class PressayAccountQueueTest {
  private val mainTasks = LinkedBlockingQueue<Runnable>()
  private val background = Executors.newSingleThreadExecutor()
  private val queue = PressayAccountQueue(background) { mainTasks.put(it) }

  private fun drainMain(count: Int) = repeat(count) { checkNotNull(mainTasks.poll(5, TimeUnit.SECONDS)).run() }

  @Test fun 工作在调用线程上运行结果通过主线程返回() {
    val caller = Thread.currentThread()
    var workThread: Thread? = null
    var delivered: Result<Int>? = null
    queue.submit({
      workThread = Thread.currentThread()
      42
    }) { delivered = it }
    assertEquals(null, delivered)
    drainMain(1)
    assertNotEquals(caller, workThread)
    assertEquals(42, delivered?.getOrNull())
  }

  @Test fun 提交保持顺序在压缩和追加之间() {
    val order = mutableListOf<String>()
    val gate = CountDownLatch(1)
    queue.run {
      gate.await(5, TimeUnit.SECONDS)
      synchronized(order) { order.add("compact") }
    }
    queue.submit({ synchronized(order) { order.add("append-1") } }) {}
    queue.submit({ synchronized(order) { order.add("append-2") } }) {}
    gate.countDown()
    drainMain(2)
    assertEquals(listOf("compact", "append-1", "append-2"), order)
  }

  @Test fun 失败已送达主队列不中断队列() {
    var failed: Result<Unit>? = null
    queue.run { error("database busy") }
    queue.submit({ error("locked") }) { failed = it }
    var later: Result<String>? = null
    queue.submit({ "ok" }) { later = it }
    drainMain(2)
    assertTrue(failed!!.isFailure)
    assertEquals("ok", later?.getOrNull())
  }

  @Test fun 等待在先前提交之后执行并将结果传递给等待线程() {
    val order = mutableListOf<String>()
    val gate = CountDownLatch(1)
    val caller = Thread.currentThread()
    var workThread: Thread? = null
    // The recording list for the recording chamber must be submitted first, without waiting for results; subsequently, the background thread for reading the list must follow after it.
    queue.run {
      gate.await(5, TimeUnit.SECONDS)
      synchronized(order) { order.add("open-manifest") }
    }
    val reader = Executors.newSingleThreadExecutor()
    try {
      val read = reader.submit<String> {
        queue.await {
          workThread = Thread.currentThread()
          synchronized(order) { order.add("read-manifest") }
          "sealed"
        }
      }
      assertEquals(false, read.isDone)
      gate.countDown()
      assertEquals("sealed", read.get(5, TimeUnit.SECONDS))
      assertEquals(listOf("open-manifest", "read-manifest"), order)
      assertNotEquals(caller, workThread)
    } finally {
      reader.shutdownNow()
    }
  }

  @Test fun 等待重试工作失败并保持队列运行() {
    var thrown: Throwable? = null
    try {
      queue.await<Unit> { throw IllegalStateException("locked") }
    } catch (error: Throwable) {
      thrown = error
    }
    assertTrue(thrown is IllegalStateException)
    assertEquals("locked", thrown?.message)
    assertEquals("ok", queue.await { "ok" })
  }

  @Test fun 等待在队列中执行而非等待自身() {
    // The list reading is executed on the queue, and the list is read again in between: the one after me will be deadlocked.
    val nested = Executors.newSingleThreadExecutor().let { outer ->
      try {
        outer.submit<String> { queue.await { queue.await { "inner" } } }.get(5, TimeUnit.SECONDS)
      } finally {
        outer.shutdownNow()
      }
    }
    assertEquals("inner", nested)
  }
}
