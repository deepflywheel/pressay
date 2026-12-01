package com.deepflywheel.pressay

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

/** Recording eligibility depends only on microphone permissions; the notification channel is still pre-established, and it serves as an additional entry point for recording when the notification is visible. */
object PressayCapturePrerequisites {
  fun microphoneGranted(context: Context): Boolean = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

  fun inspect(context: Context): PressayCaptureDisclosure {
    PressayAudioForegroundService.ensureChannel(context)
    return PressayCaptureDisclosure(microphoneGranted = microphoneGranted(context))
  }

  /** Notification visibility is only displayed on the setup page and for guidance purposes, and does not participate in the recording judgment. */
  data class NotificationState(val permissionGranted: Boolean, val appEnabled: Boolean, val channelEnabled: Boolean) {
    val visible: Boolean get() = permissionGranted && appEnabled && channelEnabled
  }

  fun notificationState(context: Context): NotificationState {
    PressayAudioForegroundService.ensureChannel(context)
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    return NotificationState(
      permissionGranted = Build.VERSION.SDK_INT < 33 ||
        context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED,
      appEnabled = manager.areNotificationsEnabled(),
      channelEnabled = Build.VERSION.SDK_INT < 26 ||
        (
          manager.getNotificationChannel(PressayAudioForegroundService.CHANNEL_ID)?.importance
            ?: NotificationManager.IMPORTANCE_NONE
          ) != NotificationManager.IMPORTANCE_NONE
    )
  }
}
