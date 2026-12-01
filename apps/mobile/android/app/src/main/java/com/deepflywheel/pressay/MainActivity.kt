package com.deepflywheel.pressay

import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "PressayMobile"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate = DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    fitSystemBars()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    paintSystemBarArea()
  }

  /**
   * Android 15+ enforces full-screen mode when targeting API 35, and cannot be exited from API 36.
   * The interface is arranged without being included in the system bar – RN's SafeAreaView does not work on Android – so the root view should uniformly leave space for the system bar, notch, and input method.
   * Under full-screen mode, adjustResize no longer shrinks the window; when the input method pops up, it is left with a height at the bottom.
   */
  private fun fitSystemBars() {
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
      WindowInsetsCompat.CONSUMED
    }
    // The interface background color has been applied behind the columns. The semi-transparent mask that is automatically applied by the system with three buttons for navigation will only add an additional colored strip at the bottom.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
    paintSystemBarArea()
  }

  /** The reserved area is covered with the background color of HeroUI `background`, integrating with the page; following the system's shade variations. */
  private fun paintSystemBarArea() {
    val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    findViewById<View>(android.R.id.content).setBackgroundColor(PressayDesignColors.background(night == Configuration.UI_MODE_NIGHT_YES))
  }
}
