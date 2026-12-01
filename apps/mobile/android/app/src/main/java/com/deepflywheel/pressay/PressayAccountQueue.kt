package com.deepflywheel.pressay

import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask

/**
 * Serialized background queue for SQLite account access within processes, ime: appears and switches without blocking the main thread.
 * The history of keyboard operations includes additional features and expiration compression. The list of recordings in the recording storage can be read and written by the same process. In the same process, only it opens the account library, and the order in which operations are performed determines the order in which data is stored.
 * No conflict between SQLite write locks.
 *
 * `PressayAccountDatabase.access` Every time, it opens connections, verifies migrations, cleans up old sources, and waits up to `busy_timeout` for a lock conflict with the host app;
 * When opening for the first time, migration and old log import must also be performed. These operations must not occur on the IME main thread. The single-threaded executor maintains the order of submission:
 * Compressed and appended keystrokes of the same keyboard instance are stored in the database in the order of call; the result is returned to [main] for the caller.
 */
internal class PressayAccountQueue(private val background: Executor, private val main: Executor) {
  /** Whether the current thread is executing work in this queue: [await]. Execute locally based on this, without scheduling itself behind others. */
  private val running = ThreadLocal<Boolean>()

  private fun enqueue(task: Runnable) {
    background.execute {
      running.set(true)
      try {
        task.run()
      } finally {
        running.remove()
      }
    }
  }

  /** Background execution [work], and the results (including exceptions) are handed over to the main thread by [done]. */
  fun <T> submit(work: () -> T, done: (Result<T>) -> Unit) {
    enqueue {
      val result = runCatching(work)
      main.execute { done(result) }
    }
  }

  /** Background execution, result-independent maintenance tasks (expiration compression): If failed, this round is skipped. */
  fun run(work: () -> Unit) {
    enqueue { runCatching(work) }
  }

  /**
   * Execute [work] after the submitted work, and the calling thread waits for the result. Any exceptions from [work] are passed directly to the caller, without affecting the subsequent work in the queue.
   * For use only in background threads (native module threads of the host app, file transcription threads): The keyboard main thread should not be called, as it will wait for the database lock and migration.
   * Executed in-place while on the queue thread.
   */
  fun <T> await(work: () -> T): T {
    if (running.get() == true) return work()
    val task = FutureTask<T> { work() }
    enqueue(task)
    try {
      return task.get()
    } catch (error: java.util.concurrent.ExecutionException) {
      throw error.cause ?: error
    }
  }

  companion object {
    /** Unique queue within the process: The keyboard service is reconstructed without starting a new thread, maintaining order across instances; the recording storage and keyboard are shared. */
    val keyboard: PressayAccountQueue by lazy {
      val thread = Executors.newSingleThreadExecutor { task ->
        Thread(task, "pressay-ime-account").apply {
          isDaemon = true
          priority = Thread.NORM_PRIORITY - 1
        }
      }
      val handler = Handler(Looper.getMainLooper())
      PressayAccountQueue(thread) { handler.post(it) }
    }
  }
}
