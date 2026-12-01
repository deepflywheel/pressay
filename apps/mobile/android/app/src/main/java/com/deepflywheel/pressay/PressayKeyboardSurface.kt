package com.deepflywheel.pressay

import android.content.Context
import android.os.Bundle
import android.view.View
import com.facebook.react.ReactHost
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.JSBundleLoader
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.defaults.DefaultComponentsRegistry
import com.facebook.react.defaults.DefaultReactHostDelegate
import com.facebook.react.defaults.DefaultTurboModuleManagerDelegate
import com.facebook.react.fabric.ComponentFactory
import com.facebook.react.interfaces.fabric.ReactSurface
import com.facebook.react.runtime.ReactHostImpl
import com.facebook.react.runtime.hermes.HermesInstance
import com.facebook.react.shell.MainReactPackage

/**
 * RN on the keyboard surface: IME is installed in a single keyboard bundle, without any keys being drawn natively.
 *
 * The host is a [ReactHostImpl] of the IME itself, coexisting with the ReactHost of the host app: `DefaultReactHost` is a process-level singleton.
 * It contains the bundle of the host app, not suitable for running a second entry point. The bundle comes from assets (`bundlePressayKeyboard` output).
 * All variants do not connect to Metro, do not open the development menu.
 */
@OptIn(UnstableReactNativeAPI::class)
internal class PressayKeyboardSurface(private val context: Context, actions: PressayKeyboardActions) {
  private val host: ReactHost = ReactHostImpl(
    context.applicationContext,
    DefaultReactHostDelegate(
      jsMainModulePath = "index.keyboard",
      jsBundleLoader = JSBundleLoader.createAssetLoader(context.applicationContext, "assets://$BUNDLE_ASSET", true),
      reactPackages = listOf(MainReactPackage(), PressayKeyboardPackage(actions)),
      jsRuntimeFactory = HermesInstance(),
      turboModuleManagerDelegateBuilder = DefaultTurboModuleManagerDelegate.Builder(),
      // "One less function in the keyboard is always better than a broken input method: runtime exceptions are only recorded for diagnosis, not thrown back into the process."
      exceptionHandler = { error -> PressayDevLog.w(TAG) { "instance exception: ${error.message}" } }
    ),
    ComponentFactory().also(DefaultComponentsRegistry::register),
    allowPackagerServerAccess = false,
    useDevSupport = false
  )
  private var surface: ReactSurface? = null

  /** JS has called `ready()`: The models issued before this will only keep the latest one, and will be issued additionally when ready. */
  private var ready = false
  private var latestModel: String? = null

  init {
    // IME does not have an Activity; the surface timer and frame callback require the host to be in resumed mode.
    host.onHostResume(null)
  }

  /** Every time the system needs to input a view, a new surface is used; the initial model is provided with the initial attributes, and the first frame is complete. */
  fun createView(initialModel: String): View {
    surface?.stop()
    ready = false
    latestModel = initialModel
    val created = host.createSurface(context, MODULE_NAME, Bundle().apply { putString("initialModel", initialModel) })
    surface = created
    created.start()
    return requireNotNull(created.view) { "keyboard surface has no view" }
  }

  fun markReady() {
    ready = true
    latestModel?.let(::emitModel)
  }

  fun publish(model: String) {
    if (model == latestModel && ready) return
    latestModel = model
    if (ready) emitModel(model)
  }

  fun level(level: Float) {
    if (!ready) return
    host.currentReactContext?.emitDeviceEvent(LEVEL_EVENT, Arguments.createMap().apply { putDouble("level", level.toDouble()) })
  }

  fun destroy() {
    surface?.stop()
    surface = null
    host.destroy("Pressay IME destroyed", null)
  }

  private fun emitModel(model: String) {
    host.currentReactContext?.emitDeviceEvent(MODEL_EVENT, Arguments.createMap().apply { putString("json", model) })
  }

  companion object {
    private const val TAG = "PressayKeyboardSurface"
    private const val MODULE_NAME = "PressayKeyboard"
    private const val BUNDLE_ASSET = "keyboard.android.bundle"

    /** Same as the event name in src/keyboard/bridge.ts. */
    private const val MODEL_EVENT = "PressayKeyboardModel"
    private const val LEVEL_EVENT = "PressayKeyboardLevel"
  }
}
