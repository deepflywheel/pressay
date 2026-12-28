package com.deepflywheel.pressay

import android.Manifest
import android.accessibilityservice.AccessibilityServiceInfo
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Rect
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.security.NetworkSecurityPolicy
import android.test.InstrumentationTestCase
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.view.inputmethod.InputMethodManager
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

/** Device layer smoke: Verifies that the Manifest of the tested APK actually registers the IME and microphone foreground services. */
@Suppress("DEPRECATION")
class PressayPermissionDeniedSmokeTest : InstrumentationTestCase() {
  fun test_未授权麦克风时生产前置条件识别拒绝状态() {
    val context = instrumentation.targetContext
    assertFalse(PressayCapturePrerequisites.microphoneGranted(context))
    assertEquals(
      PressayCaptureBlocker.MICROPHONE_PERMISSION,
      PressayCapturePrerequisites.inspect(context).blocker()
    )
  }
}

@Suppress("DEPRECATION")
class PressayPlatformSmokeTest : InstrumentationTestCase() {
  fun test_安装包内的字数计量核心逐条匹配共享夹具() {
    val json = instrumentation.context.assets.open("cases.json").bufferedReader().use { it.readText() }
    val failures = wordCountFixtureMismatches(json)
    assertTrue(failures.joinToString("\n"), failures.isEmpty())
  }

  private fun eventually(timeoutMs: Long = 10_000, predicate: () -> Boolean): Boolean {
    val deadline = SystemClock.elapsedRealtime() + timeoutMs
    while (SystemClock.elapsedRealtime() < deadline) {
      if (predicate()) return true
      Thread.sleep(100)
    }
    return predicate()
  }

  private fun shell(command: String): String {
    val descriptor: ParcelFileDescriptor = instrumentation.uiAutomation.executeShellCommand(command)
    return ParcelFileDescriptor.AutoCloseInputStream(descriptor).bufferedReader().use { it.readText().trim() }
  }

  private fun visibleKeyNode(root: AccessibilityNodeInfo, label: String): AccessibilityNodeInfo? {
    val pending = ArrayDeque<AccessibilityNodeInfo>()
    pending.add(root)
    while (pending.isNotEmpty()) {
      val node = pending.removeFirst()
      if (node.isVisibleToUser && (
          node.text?.toString()?.equals(label, ignoreCase = true) == true ||
            node.contentDescription?.toString()?.equals(label, ignoreCase = true) == true
          )
      ) {
        return node
      }
      repeat(node.childCount) { index -> node.getChild(index)?.let(pending::addLast) }
    }
    return null
  }

  fun test_生产QA构建隔离安装且使用生产运行配置() {
    val context = instrumentation.targetContext
    assertEquals("instrumentation 必须指向隔离 QA 包", "com.deepflywheel.pressay.qa", context.packageName)
    assertFalse("productionQa 不得启用 React Native 开发模式", BuildConfig.DEBUG)
    assertFalse(
      "productionQa 不得允许明文网络",
      NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted
    )
    assertFalse(
      "productionQa target 不得带 debuggable flag",
      context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
    )
  }

  fun test_键盘服务和前台服务按安全边界声明() {
    val context = instrumentation.targetContext
    val info = context.packageManager.getPackageInfo(
      context.packageName,
      PackageManager.GET_SERVICES or PackageManager.GET_PERMISSIONS
    )
    val services = info.services.orEmpty().associateBy { it.name }
    val keyboard = services[PressayKeyboardService::class.java.name]
    val foreground = services[PressayAudioForegroundService::class.java.name]

    assertNotNull("IME service 未进入最终 Manifest", keyboard)
    assertEquals(Manifest.permission.BIND_INPUT_METHOD, keyboard?.permission)
    assertTrue("IME 必须由系统绑定", keyboard?.exported == true)
    assertNotNull("麦克风前台服务未进入最终 Manifest", foreground)
    assertFalse("麦克风前台服务不得导出", foreground?.exported == true)
    if (Build.VERSION.SDK_INT >= 29) {
      assertTrue(
        "前台服务必须声明 microphone type",
        (foreground?.foregroundServiceType ?: 0) and ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE != 0
      )
    }
    val requested = info.requestedPermissions.orEmpty().toSet()
    assertTrue(requested.contains(Manifest.permission.RECORD_AUDIO))
    assertTrue(requested.contains(Manifest.permission.FOREGROUND_SERVICE))
    if (Build.VERSION.SDK_INT >= 34) assertTrue(requested.contains(Manifest.permission.FOREGROUND_SERVICE_MICROPHONE))
    assertFalse(
      "用户正文与凭据所在应用禁止系统备份",
      context.applicationInfo.flags and ApplicationInfo.FLAG_ALLOW_BACKUP != 0
    )
  }

  fun test_录音通知通道由生产代码创建() {
    if (Build.VERSION.SDK_INT < 26) return
    val context = instrumentation.targetContext
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    manager.deleteNotificationChannel(PressayAudioForegroundService.CHANNEL_ID)
    PressayAudioForegroundService.ensureChannel(context)
    val channel = manager.getNotificationChannel(PressayAudioForegroundService.CHANNEL_ID)
    assertNotNull("录音通知 channel 未创建", channel)
    assertEquals(NotificationManager.IMPORTANCE_LOW, channel.importance)
    manager.deleteNotificationChannel(PressayAudioForegroundService.CHANNEL_ID)
  }

  fun test_键盘服务绑定后经真实InputConnection写入() {
    checkTypingKey("a", expected = "A")
  }

  fun test_英文键盘点击一次退格只删除光标前的完整表情且不留下半个代理对() {
    checkTypingKey("delete", initial = "A😀B", start = 3, expected = "AB")
  }

  fun test_英文键盘点击一次退格只删除选中文字且保留选区两侧正文() {
    checkTypingKey("delete", initial = "ABCdefXYZ", start = 3, end = 6, expected = "ABCXYZ")
  }

  private fun checkTypingKey(
    label: String,
    initial: String = "",
    start: Int = initial.length,
    end: Int = start,
    expected: String
  ) {
    // The applicationId has the `.qa` suffix, while the Kotlin namespace remains in the formal `com.deepflywheel.pressay` format;
    // The InputMethodInfo ID must be specified as "installation package/absolute service class", and cannot be guessed based on the relative class name.
    val component = instrumentation.targetContext.packageName + "/" + PressayKeyboardService::class.java.name
    val inputMethodManager = instrumentation.targetContext
      .getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
    fun selected() = shell("settings get secure default_input_method")
    fun enabled() = inputMethodManager.enabledInputMethodList.any { it.id == component }
    val previousIme = selected()
    val previouslyEnabled = enabled()
    var activity: PressayImeHostActivity? = null
    // The newly installed default enabled list only includes the voice interface. The selected items are located on it—that is, the interface without alphanumeric keys.
    // This test case demonstrates that the typed text is written to the host through a real InputConnection, so it follows the writer format of the host app first.
    // Seed a previous English selection to exercise voice-first entry.
    val store = PressayStore.forContext(instrumentation.targetContext)
    store.writeAtomic(
      store.deviceFile,
      JSONObject().put("localeOverride", "en-US").put(
        "keyboards",
        JSONArray()
          .put(JSONObject().put("type", "voice").put("id", "voice"))
          .put(
            JSONObject()
              .put("type", "ime")
              .put("id", "ime:en-US:qwerty")
              .put("language", "en")
              .put("locale", "en-US")
              .put("layout", "qwerty")
          )
      ).toString()
    )
    store.writeAtomic(store.keyboardFile, JSONObject().put("selectedKeyboardId", "ime:en-US:qwerty").toString())
    try {
      // After a fresh installation, InputMethodManagerService asynchronously refreshes the service directory; first observe the components actually registered by the system.
      // Do not allow the error output from `ime enable` to be ignored, and continue to use the system keyboard to create fake green status or cause random failures.
      assertTrue(
        "系统没有登记 productionQa 的 Pressay IME",
        eventually {
          inputMethodManager.inputMethodList.any { it.id == component }
        }
      )
      // The service registry, enabled list and selected IME become visible independently.
      if (!previouslyEnabled) shell("ime enable $component")
      assertTrue("系统未启用本轮 Pressay IME", eventually { enabled() })
      shell("ime set $component")
      assertTrue("系统未选中本轮 Pressay IME", eventually { selected() == component })
      val intent = Intent(instrumentation.targetContext, PressayImeHostActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val host = instrumentation.startActivitySync(intent) as PressayImeHostActivity
      activity = host
      if (initial.isNotEmpty()) {
        instrumentation.runOnMainSync {
          host.editor.setText(initial)
          host.editor.setSelection(start, end)
        }
      }
      val hostInput = host.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
      assertTrue(
        "宿主编辑器尚未获得窗口焦点或系统未接收键盘显示请求",
        eventually {
          var requested = false
          instrumentation.runOnMainSync {
            val editor = host.editor
            if (editor.hasWindowFocus() && editor.requestFocus()) {
              requested = hostInput.showSoftInput(editor, InputMethodManager.SHOW_IMPLICIT)
            }
          }
          requested
        }
      )

      // UiAutomation does not retrieve interactive windows by default; explicitly enable the system accessibility flag, then read the data.
      // TYPE_INPUT_METHOD is the actual IME window mounted by InputMethodManager, not a fake node in the test.
      instrumentation.uiAutomation.serviceInfo = instrumentation.uiAutomation.serviceInfo.apply {
        flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
      }
      fun keyNode(target: String = label): AccessibilityNodeInfo? {
        // The same IME may have replaced its window since the last editor. Inspect the current tree.
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.clearCache()
        return instrumentation.uiAutomation.windows
          .filter { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
          .mapNotNull { it.root }
          .filter { it.packageName?.toString() == instrumentation.targetContext.packageName }
          .firstNotNullOfOrNull { visibleKeyNode(it, target) }
      }
      // A new installation with both panes enabled shows the animated tutorial before typing.
      val tutorial = instrumentation.targetContext.getSharedPreferences("keyboard-tutorial", Context.MODE_PRIVATE)
      if (!tutorial.getBoolean("seen", false)) {
        for (button in listOf("Next", "Got it")) {
          assertTrue("Could not advance keyboard tutorial: $button", eventually {
            keyNode(button)?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
          })
        }
        assertTrue("Keyboard tutorial completion was not saved", eventually { tutorial.getBoolean("seen", false) })
      }
      assertTrue("English tab did not appear", eventually { keyNode("EN") != null })
      assertFalse("A previous typing selection leaked into the editor", keyNode("EN")!!.isSelected)
      assertTrue("Could not select English", keyNode("EN")!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
      assertTrue("真实 Pressay IME 的 $label 键未显示", eventually { keyNode() != null })
      // The system may still be moving the IME when the first frame is visible; read the screen coordinates again after the window events stabilize.
      instrumentation.uiAutomation.waitForIdle(500, 10_000)
      // A visible key may precede the editor connection or the final IME layout.
      // Sample the target twice before injecting a single down/up pair.
      val bounds = Rect()
      assertTrue(
        "真实 $label 键位置或宿主选区未稳定",
        eventually {
          var ready = false
          instrumentation.runOnMainSync {
            val editor = host.editor
            ready = editor.hasWindowFocus() && hostInput.isActive(editor) &&
              editor.selectionStart == start && editor.selectionEnd == end &&
              editor.text.toString() == initial
          }
          val current = Rect()
          if (ready) keyNode()?.getBoundsInScreen(current)
          val stable = !current.isEmpty && current == bounds
          bounds.set(current)
          stable
        }
      )
      val downTime = SystemClock.uptimeMillis()
      for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
        val event = MotionEvent.obtain(
          downTime,
          SystemClock.uptimeMillis(),
          action,
          bounds.exactCenterX(),
          bounds.exactCenterY(),
          0
        ).apply { source = InputDevice.SOURCE_TOUCHSCREEN }
        try {
          assertTrue("系统未接受 Pressay 键面触摸事件", instrumentation.uiAutomation.injectInputEvent(event, true))
        } finally {
          event.recycle()
        }
        if (action == MotionEvent.ACTION_DOWN) SystemClock.sleep(50)
      }
      var observed = ""
      val matched = eventually {
        instrumentation.runOnMainSync { observed = host.editor.text.toString() }
        observed == expected
      }
      assertTrue("Pressay IME 点击 $label 键后宿主正文应为 $expected，实际为 $observed", matched)
    } finally {
      try {
        // Wait for the editor and IME teardown before the next case enables the same service.
        activity?.let { host ->
          instrumentation.runOnMainSync { host.finish() }
          // An idle main looper can precede the end of the system's close animation.
          assertTrue(
            "上一轮编辑器窗口尚未销毁",
            eventually {
              var destroyed = false
              instrumentation.runOnMainSync { destroyed = host.isDestroyed && !host.editor.isAttachedToWindow }
              destroyed
            }
          )
          instrumentation.uiAutomation.waitForIdle(500, 10_000)
        }
        if (previousIme.isNotBlank() && previousIme != "null") {
          shell("ime set $previousIme")
          assertTrue("系统未恢复原输入法", eventually { selected() == previousIme })
        }
        if (!previouslyEnabled) {
          shell("ime disable $component")
          assertTrue("测试输入法未停用", eventually { !enabled() && selected() != component })
        }
      } finally {
        store.remove(store.deviceFile)
        store.remove(store.keyboardFile)
      }
    }
  }

  fun test_外部授予麦克风权限后恢复生产录音资格() {
    val context = instrumentation.targetContext
    assertTrue("runner 必须在本组开始前授予麦克风权限", PressayCapturePrerequisites.microphoneGranted(context))
    assertTrue(
      "重新授权后不得继续报告麦克风权限缺失",
      PressayCapturePrerequisites.inspect(context).blocker() != PressayCaptureBlocker.MICROPHONE_PERMISSION
    )
  }

  fun test_前台服务启动和通知停止使用生产录音生命周期() {
    val context = instrumentation.targetContext
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val automation = instrumentation.uiAutomation
    val microphoneWasGranted =
      context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    val notificationWasGranted = Build.VERSION.SDK_INT < 33 ||
      context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    val owner = Any()
    val stopped = CountDownLatch(1)
    var activity: PressayImeHostActivity? = null
    try {
      automation.grantRuntimePermission(context.packageName, Manifest.permission.RECORD_AUDIO)
      if (Build.VERSION.SDK_INT >= 33) {
        automation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
      }
      activity = instrumentation.startActivitySync(
        Intent(instrumentation.targetContext, PressayImeHostActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      ) as PressayImeHostActivity
      PressayCaptureStopController.register(owner) { stopped.countDown() }
      instrumentation.runOnMainSync { PressayAudioForegroundService.start(context) }
      assertTrue(
        "前台录音服务没有发布 ongoing 通知",
        eventually {
          manager.activeNotifications.any { it.id == PressayAudioForegroundService.NOTIFICATION_ID }
        }
      )

      context.startService(
        Intent(context, PressayAudioForegroundService::class.java)
          .setAction(PressayAudioForegroundService.ACTION_STOP)
      )
      assertTrue("通知停止动作没有进入 capture controller", stopped.await(5, TimeUnit.SECONDS))
      assertTrue(
        "停止动作后前台服务通知仍残留",
        eventually {
          manager.activeNotifications.none { it.id == PressayAudioForegroundService.NOTIFICATION_ID }
        }
      )
    } finally {
      PressayCaptureStopController.unregister(owner)
      PressayAudioForegroundService.stop(context)
      activity?.finish()
      if (!microphoneWasGranted) {
        automation.revokeRuntimePermission(context.packageName, Manifest.permission.RECORD_AUDIO)
      }
      if (Build.VERSION.SDK_INT >= 33 && !notificationWasGranted) {
        automation.revokeRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
      }
    }
  }
}
