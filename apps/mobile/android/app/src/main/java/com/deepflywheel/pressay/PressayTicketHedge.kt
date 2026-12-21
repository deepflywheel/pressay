package com.deepflywheel.pressay

import java.io.IOException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/**
 * Hedged realtime ticket request; the Kotlin mirror of `speech-client/src/ticket-hedge.ts`.
 *
 * Every attempt MUST carry the same `requestId`: the server joins a concurrent duplicate onto the issuance already in
 * flight (or replays the finished one), so a hedge never mints a second provider credential.
 *
 * - The next attempt starts when nothing has answered after `hedgeDelayMs`, or right away when an attempt fails
 *   without an answer from the server (transport failure) and the budget allows.
 * - All attempts share one budget of `timeoutMs` counted from the first send: attempt `i` is given whatever is left.
 * - A settled answer (a value, or a non-transport failure such as an HTTP rejection) wins and cancels the rest. If
 *   every attempt fails in transport, the last failure is thrown, so the caller still sees timeout vs network.
 */
internal object PressayTicketHedge {
  /** One attempt: its 0-based index, its own timeout (what is left of the budget), and cancellation by the hedge. */
  class Attempt internal constructor(val index: Int, val timeoutMs: Long) {
    private val lock = Any()
    private var cancelled = false
    private var onCancel: (() -> Unit)? = null

    val isCancelled: Boolean get() = synchronized(lock) { cancelled }

    /** Runs [action] when another attempt wins or the caller abandons the request (immediately if already so). */
    fun onCancel(action: () -> Unit) {
      val runNow = synchronized(lock) {
        if (!cancelled) onCancel = action
        cancelled
      }
      if (runNow) action()
    }

    internal fun cancel() {
      val action = synchronized(lock) {
        if (cancelled) return
        cancelled = true
        onCancel
      }
      runCatching { action?.invoke() }
    }
  }

  /**
   * How the hedge went: requests sent (hedged resends included) and the wait from the first send to the settled
   * answer — the client ASR diagnostics `realtimeGrantAttempts` / `realtimeGrantWaitMs` (contracts `TicketHedgeStats`).
   */
  data class Stats(val attempts: Int, val elapsedMs: Long)

  private const val ABANDON_POLL_MS = 200L

  /**
   * Blocks until the hedge settles. [abandoned] is the caller's own cancellation (the run ended or the connection
   * attempt was replaced): no further attempts start, the ones in flight are cancelled, and their failure is thrown.
   * [onSettled] is called once, on the calling thread before this returns or throws, however the hedge ended.
   */
  fun <T> run(
    send: (Attempt) -> T,
    isTransportFailure: (Throwable) -> Boolean = { it is IOException },
    abandoned: () -> Boolean = { false },
    timeoutMs: Long = PressaySpeechTicket.TIMEOUT_MS,
    hedgeDelayMs: Long = PressaySpeechTicket.HEDGE_DELAY_MS,
    maxAttempts: Int = PressaySpeechTicket.MAX_ATTEMPTS.toInt(),
    now: () -> Long = { System.nanoTime() / 1_000_000L },
    launch: (Runnable) -> Unit = { task -> thread(name = "pressay-ticket-attempt", isDaemon = true) { task.run() } },
    onSettled: ((Stats) -> Unit)? = null
  ): T {
    val startedAt = now()
    val limit = maxAttempts.coerceAtLeast(1)
    val outcomes = LinkedBlockingQueue<Result<T>>()
    val attempts = ArrayList<Attempt>()
    var pending = 0
    var nextHedgeAt = Long.MAX_VALUE
    var abandonHandled = false

    fun remainingMs() = timeoutMs - (now() - startedAt)
    fun canLaunch() = attempts.size < limit && remainingMs() > 0 && !abandoned()
    fun launchAttempt() {
      val attempt = Attempt(attempts.size, remainingMs().coerceAtLeast(1))
      attempts += attempt
      pending += 1
      nextHedgeAt = if (attempts.size < limit) now() + hedgeDelayMs else Long.MAX_VALUE
      launch(Runnable { outcomes.put(runCatching { send(attempt) }) })
    }

    try {
      // Even an already abandoned request makes one attempt, so the caller gets its own cancellation shape.
      launchAttempt()
      while (true) {
        if (!abandonHandled && abandoned()) {
          abandonHandled = true
          nextHedgeAt = Long.MAX_VALUE
          attempts.forEach { it.cancel() }
        }
        val waitMs = (nextHedgeAt - now()).coerceIn(0L, ABANDON_POLL_MS)
        val outcome = outcomes.poll(waitMs, TimeUnit.MILLISECONDS)
        if (outcome == null) {
          if (now() >= nextHedgeAt) {
            if (canLaunch()) launchAttempt() else nextHedgeAt = Long.MAX_VALUE
          }
          continue
        }
        pending -= 1
        val error = outcome.exceptionOrNull() ?: return outcome.getOrThrow()
        if (!isTransportFailure(error)) throw error
        // Fail fast to the next attempt instead of waiting out the hedge delay.
        if (canLaunch()) {
          launchAttempt()
        } else if (pending == 0) {
          throw error
        }
      }
    } finally {
      // The winner is done already; everything else is a loser (or the caller gave up).
      attempts.forEach { it.cancel() }
      onSettled?.let { callback ->
        runCatching { callback(Stats(attempts.size, (now() - startedAt).coerceAtLeast(0L))) }
      }
    }
  }

  /**
   * The OkHttp binding used for `/speech/runs`. Attempt 0 uses [base] (its pooled, possibly warm connection);
   * every hedged attempt gets a client with its own [ConnectionPool], so it opens a fresh TCP/TLS connection instead of
   * queueing behind a stuck pooled one (HTTP/2 would otherwise multiplex it onto the same socket).
   * [read] turns the response into the result; throwing a non-IOException from it settles the hedge.
   */
  fun <T> execute(
    base: OkHttpClient,
    request: Request,
    abandoned: () -> Boolean = { false },
    timeoutMs: Long = PressaySpeechTicket.TIMEOUT_MS,
    hedgeDelayMs: Long = PressaySpeechTicket.HEDGE_DELAY_MS,
    maxAttempts: Int = PressaySpeechTicket.MAX_ATTEMPTS.toInt(),
    onSettled: ((Stats) -> Unit)? = null,
    read: (Response) -> T
  ): T = run(
    send = { attempt ->
      val client = clientFor(base, attempt.index, attempt.timeoutMs)
      val call = client.newCall(request)
      attempt.onCancel { call.cancel() }
      try {
        call.execute().use(read)
      } catch (error: IOException) {
        // A connection that produced no answer must not serve the next run either: drop the idle ones it may share.
        if (attempt.index == 0) runCatching { base.connectionPool.evictAll() }
        throw error
      } finally {
        if (client.connectionPool !== base.connectionPool) runCatching { client.connectionPool.evictAll() }
      }
    },
    abandoned = abandoned,
    timeoutMs = timeoutMs,
    hedgeDelayMs = hedgeDelayMs,
    maxAttempts = maxAttempts,
    onSettled = onSettled
  )

  /** Attempt 0 shares [base]'s pool; later attempts get a private pool so they never reuse its connections. */
  fun clientFor(base: OkHttpClient, attemptIndex: Int, timeoutMs: Long): OkHttpClient = base.newBuilder()
    .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
    .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
    .apply { if (attemptIndex > 0) connectionPool(ConnectionPool(1, 1, TimeUnit.SECONDS)) }
    .build()
}
