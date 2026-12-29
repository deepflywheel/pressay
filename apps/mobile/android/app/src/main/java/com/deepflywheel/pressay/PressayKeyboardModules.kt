package com.deepflywheel.pressay

import android.os.Handler
import android.os.Looper
import com.deepflywheel.pressay.ime.PressayRime
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import java.util.concurrent.Executors

/**
 * The RN keyboard surface enables all the actions that can be done natively (src/keyboard/bridge.ts `KeyboardHost`, surface runtime):
 * Do only things related to system interaction—writing hosts, switching keyboards, recording gestures, persistence and touch; no interface decisions should go back to the native system.
 */
internal interface PressayKeyboardActions {
  fun surfaceReady()
  fun insertText(text: String)
  fun setComposition(text: String)
  fun deleteBackward()
  fun performReturn()
  fun selectKeyboard(id: String)
  fun markSwitchTutorialSeen()
  fun openTranslationSettings()
  fun openKeyboardSettings()

  /** The touch event comes with a `MotionEvent.eventTime` (boot monotonic clock, in milliseconds), which is the clock of `T_press` / `T_stop`. */
  fun voicePressIn(timestampMs: Long)
  fun voicePressOut(timestampMs: Long, cancelled: Boolean)

  /** The translation targets the action of releasing in a certain language; the timestamp rules are the same as those for capsules. */
  fun voiceTranslate(timestampMs: Long, language: String)

  /** Press and release the "Help Write" button; the timestamp rules are the same as those for capsules. */
  fun commandPressIn(timestampMs: Long)
  fun commandPressOut(timestampMs: Long, cancelled: Boolean)

  /** The rewrite range picker is released on a range (`all` / `paragraph`); the timestamp rules are the same as those for capsules. */
  fun commandRange(timestampMs: Long, scope: String)
  fun abortRun()

  /** Undo / redo key on the voice face: the latest dictation's text only (PressayDictationUndo). */
  fun undoDictation()
  fun redoDictation()
  fun dismissVersionNotice(id: Int)
  fun noticeVisibility(id: Int, visible: Boolean)
  fun noticeAction(id: Int)
  fun haptic()
  fun log(message: String)
}

internal class PressayKeyboardPackage(private val actions: PressayKeyboardActions) : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(PressayKeyboardHostModule(context, actions), PressayImeModule(context))

  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

/** Calls on the JS thread are transferred to the main thread in the order they arrive. The InputConnection and view of IME only interact with the main thread. */
internal class PressayKeyboardHostModule(
  context: ReactApplicationContext,
  private val actions: PressayKeyboardActions
) : ReactContextBaseJavaModule(context) {
  private val main = Handler(Looper.getMainLooper())

  override fun getName(): String = "PressayKeyboardHost"

  private fun onMain(block: () -> Unit) {
    main.post(block)
  }

  @ReactMethod fun ready() = onMain(actions::surfaceReady)

  @ReactMethod fun insertText(text: String) = onMain { actions.insertText(text) }

  @ReactMethod fun setComposition(text: String) = onMain { actions.setComposition(text) }

  @ReactMethod fun deleteBackward() = onMain(actions::deleteBackward)

  @ReactMethod fun performReturn() = onMain(actions::performReturn)

  @ReactMethod fun selectKeyboard(id: String) = onMain { actions.selectKeyboard(id) }

  /** For Android, use the system switch entry. Do not include the Earth key on the keyboard. Keep the method with the same name only for the same JS on both ends. */
  @ReactMethod fun advanceInputMode() = Unit

  @ReactMethod fun openTranslationSettings() = onMain(actions::openTranslationSettings)
  @ReactMethod fun openKeyboardSettings() = onMain(actions::openKeyboardSettings)

  @ReactMethod fun voicePressIn(timestampMs: Double) = onMain { actions.voicePressIn(timestampMs.toLong()) }

  @ReactMethod fun voicePressOut(timestampMs: Double, cancelled: Boolean) = onMain { actions.voicePressOut(timestampMs.toLong(), cancelled) }

  @ReactMethod fun voiceTranslate(timestampMs: Double, language: String) = onMain { actions.voiceTranslate(timestampMs.toLong(), language) }

  @ReactMethod fun commandPressIn(timestampMs: Double) = onMain { actions.commandPressIn(timestampMs.toLong()) }

  @ReactMethod fun commandPressOut(timestampMs: Double, cancelled: Boolean) = onMain { actions.commandPressOut(timestampMs.toLong(), cancelled) }

  @ReactMethod fun commandRange(timestampMs: Double, scope: String) = onMain { actions.commandRange(timestampMs.toLong(), scope) }

  @ReactMethod fun abortRun() = onMain(actions::abortRun)

  @ReactMethod fun undoDictation() = onMain(actions::undoDictation)

  @ReactMethod fun redoDictation() = onMain(actions::redoDictation)

  @ReactMethod fun dismissVersionNotice(id: Double) = onMain { actions.dismissVersionNotice(id.toInt()) }

  @ReactMethod fun noticeVisibility(id: Double, visible: Boolean) = onMain { actions.noticeVisibility(id.toInt(), visible) }
  @ReactMethod fun noticeAction(id: Double) = onMain { actions.noticeAction(id.toInt()) }

  @ReactMethod fun haptic() = onMain(actions::haptic)

  @ReactMethod fun setGlobeFrame(@Suppress("UNUSED_PARAMETER") x: Double, @Suppress("UNUSED_PARAMETER") y: Double, @Suppress("UNUSED_PARAMETER") width: Double, @Suppress("UNUSED_PARAMETER") height: Double) = Unit

  @ReactMethod fun markSwitchTutorialSeen() = onMain(actions::markSwitchTutorialSeen)

  @ReactMethod fun log(message: String) = onMain { actions.log(message) }

  @ReactMethod fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) = Unit

  @ReactMethod fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Double) = Unit
}

/**
 * Input method engine session: Both ends send the same C++ core a JSON snapshot.
 * Conversation operations are executed serially on a background thread, without blocking the JS thread from the main thread; conversations are destroyed along with the surface runtime.
 */
internal class PressayImeModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val executor = Executors.newSingleThreadExecutor()
  private var session: PressayRime? = null

  override fun getName(): String = "PressayIme"

  private fun run(promise: Promise, block: () -> String) {
    executor.execute {
      try {
        promise.resolve(block())
      } catch (error: Throwable) {
        promise.reject("ime_failed", error.message, error)
      }
    }
  }

  private fun current(block: (PressayRime) -> String): String = session?.let(block) ?: NOT_READY

  @ReactMethod fun open(schema: String, promise: Promise) = run(promise) {
    session?.close()
    // If the establishment fails, the status will be downgraded to “not ready”. Please enter the characters directly, without any word segmentation.
    session = PressayRime.open(context, schema)
    current { it.snapshot() }
  }

  @ReactMethod fun close(promise: Promise) {
    executor.execute {
      session?.close()
      session = null
      promise.resolve(null)
    }
  }

  @ReactMethod fun type(letter: String, promise: Promise) = run(promise) {
    val key = letter.firstOrNull() ?: return@run current { it.snapshot() }
    current { it.type(key) }
  }

  @ReactMethod fun backspace(promise: Promise) = run(promise) { current { it.backspace() } }

  @ReactMethod fun confirm(promise: Promise) = run(promise) { current { it.confirm() } }

  @ReactMethod fun select(index: Double, promise: Promise) = run(promise) { current { it.select(index.toInt()) } }

  @ReactMethod fun commitRaw(promise: Promise) = run(promise) { current { it.commitRaw() } }

  @ReactMethod fun changePage(backward: Boolean, promise: Promise) = run(promise) { current { it.changePage(backward) } }

  @ReactMethod fun clear(promise: Promise) = run(promise) { current { it.clear() } }

  override fun invalidate() {
    executor.execute {
      session?.close()
      session = null
    }
    executor.shutdown()
    super.invalidate()
  }

  private companion object {
    const val NOT_READY = "{\"ready\":false}"
  }
}
