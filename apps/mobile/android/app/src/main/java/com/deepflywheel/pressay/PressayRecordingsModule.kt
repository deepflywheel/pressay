package com.deepflywheel.pressay

import android.util.Base64
import com.deepflywheel.pressay.audio.LiveOpusEncoder
import com.facebook.react.bridge.*
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

class PressayRecordingsModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val opusLock = Any()
  private val opus = mutableMapOf<String, Pair<LiveOpusEncoder, PressayAuthSnapshot>>()
  private fun currentOwner() = PressayStore.forContext(context).let { PressayAuthSnapshot.of(it.readObject(it.authFile)) }

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun openOpus(): String? = synchronized(opusLock) {
    try {
      val id = UUID.randomUUID().toString()
      opus[id] = LiveOpusEncoder() to currentOwner()
      id
    } catch (_: Throwable) {
      null
    }
  }

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun writeOpus(id: String, base64: String): String? = synchronized(opusLock) {
    try {
      val entry = opus[id] ?: return@synchronized null
      check(entry.second == currentOwner())
      val bytes = Base64.decode(base64, Base64.NO_WRAP)
      check(bytes.isNotEmpty() && bytes.size <= 65536 && bytes.size % 2 == 0)
      Base64.encodeToString(entry.first.encode(bytes), Base64.NO_WRAP)
    } catch (_: Throwable) {
      null
    }
  }

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun finishOpus(id: String): String? = synchronized(opusLock) {
    try {
      val entry = opus[id] ?: return@synchronized null
      check(entry.second == currentOwner())
      Base64.encodeToString(entry.first.finish(), Base64.NO_WRAP)
    } catch (_: Throwable) {
      null
    }
  }

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun freeOpus(id: String): Boolean = synchronized(opusLock) {
    opus.remove(id)?.first?.close()
    true
  }
  private val recordings = PressayRecordingStore.forContext(context)
  private val uploads = PressayFileUpload(context)
  private val queue = Executors.newCachedThreadPool()
  override fun getName() = "PressayRecordings"
  private fun run(promise: Promise, work: () -> Any?) {
    val store = PressayStore.forContext(context)
    val captured = PressayAuthSnapshot.of(store.readObject(store.authFile))
    queue.execute {
      try {
        check(captured == PressayAuthSnapshot.of(store.readObject(store.authFile)))
        val result = work()
        check(captured == PressayAuthSnapshot.of(store.readObject(store.authFile)))
        promise.resolve(result)
      } catch (error: Throwable) {
        promise.reject(if (error is PressayFileUpload.FileUploadFailure) "file_${error.outcome}" else "recording_unavailable", "Recording unavailable")
      }
    }
  }

  @ReactMethod fun begin(id: String, mode: String, token: String, promise: Promise) = run(promise) {
    val auth = PressayAuthSnapshot.of(PressayStore.forContext(context).readObject(PressayStore.forContext(context).authFile))
    check(auth.accessToken == token)
    recordings.begin(id, mode, auth, awaitManifest = true)
  }

  @ReactMethod fun beginTransient(id: String, mode: String, token: String, promise: Promise) = run(promise) {
    val store = PressayStore.forContext(context)
    val auth = PressayAuthSnapshot.of(store.readObject(store.authFile))
    check(auth.accessToken == token)
    recordings.begin(id, mode, auth, allowTransient = true, awaitManifest = true)
  }

  @ReactMethod fun discardTransient(id: String, promise: Promise) = run(promise) {
    recordings.discardTransient(id)
    null
  }

  @ReactMethod fun seal(id: String, complete: Boolean, promise: Promise) = run(promise) { recordings.seal(id, complete)?.toString() }

  @ReactMethod fun list(promise: Promise) = run(promise) { JSONArray(recordings.list()).toString() }

  @ReactMethod fun update(id: String, json: String, token: String, promise: Promise) = run(promise) {
    check(PressayStore.forContext(context).accessToken() == token)
    recordings.update(id, JSONObject(json)).toString()
  }

  @ReactMethod fun remove(id: String, promise: Promise) = run(promise) {
    uploads.cancel(id)
    uploads.cancel(uploads.feedbackKey(id))
    recordings.remove(id)
    null
  }

  @ReactMethod fun upload(id: String, grant: String, terms: String, hints: String, token: String, promise: Promise) = run(promise) { uploads.transcribe(id, JSONObject(grant), JSONArray(terms), JSONArray(hints), token) }

  @ReactMethod fun cancel(id: String, promise: Promise) = run(promise) {
    uploads.cancel(id)
    null
  }

  /** Number of bytes of feedback with attached audio; file path within native boundaries. */
  @ReactMethod fun audioBytes(id: String, promise: Promise) = run(promise) { recordings.feedbackAudio(id).size.toDouble() }

  @ReactMethod fun uploadFeedback(id: String, url: String, bytes: Double, token: String, promise: Promise) = run(promise) {
    uploads.putFeedbackAudio(id, url, bytes.toLong(), token)
    null
  }
  override fun invalidate() {
    synchronized(opusLock) {
      opus.values.forEach { it.first.close() }
      opus.clear()
    }
    uploads.cancelAll()
    recordings.invalidate()
    queue.shutdown()
    super.invalidate()
  }
}
