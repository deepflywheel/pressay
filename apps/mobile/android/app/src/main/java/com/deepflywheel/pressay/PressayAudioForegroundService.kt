package com.deepflywheel.pressay

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

class PressayAudioForegroundService : Service() {
  override fun onCreate() {
    super.onCreate()
    val strings = PressayNativeStrings(this)
    ensureChannel(this)
    val immutable = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val openPressay = PendingIntent.getActivity(
      this,
      0,
      Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      immutable
    )
    val stopCapture = PendingIntent.getService(
      this,
      1,
      Intent(this, PressayAudioForegroundService::class.java).setAction(ACTION_STOP),
      immutable
    )
    startForeground(
      NOTIFICATION_ID,
      NotificationCompat.Builder(this, CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_stat_pressay)
        .setContentTitle(strings.get(R.string.recording_notification_title))
        .setContentText(strings.get(R.string.recording_notification_text))
        .setContentIntent(openPressay)
        .addAction(0, strings.get(R.string.action_stop_recording), stopCapture)
        .setOngoing(true)
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .build()
    )
    synchronized(LOCK) { created = true }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      PressayCaptureStopController.stop()
      stopSelf()
    } else if (synchronized(LOCK) { stopPending.also { stopPending = false } }) {
      // The startup request was canceled before it could be executed (canceled immediately after pressing): It has now entered the foreground, allowing for a safe shutdown.
      synchronized(LOCK) { startRequested = false }
      stopSelf()
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    synchronized(LOCK) { created = false }
    super.onDestroy()
  }
  override fun onBind(intent: Intent?): IBinder? = null

  companion object {
    const val CHANNEL_ID = "pressay-voice-input"
    internal const val ACTION_STOP = "com.deepflywheel.pressay.action.STOP_VOICE_CAPTURE"
    internal const val NOTIFICATION_ID = 5017
    private val LOCK = Any()
    private var startRequested = false
    private var created = false
    private var stopPending = false

    fun start(context: Context) {
      synchronized(LOCK) {
        startRequested = true
        stopPending = false
      }
      ContextCompat.startForegroundService(context, Intent(context, PressayAudioForegroundService::class.java))
    }

    /**
     * After `startForegroundService`, before the service is transferred to `startForeground`, it will be `stopService`. The system will
     * ForegroundServiceDidNotStartInTimeException: Terminate the entire process (cancel the action immediately after pressing the voice button to avoid collision).
     * So when the startup is not yet in place, just record it as a pending stop. After the service enters the foreground, it will stop automatically.
     */
    fun stop(context: Context) {
      synchronized(LOCK) {
        if (startRequested && !created) {
          stopPending = true
          return
        }
        startRequested = false
        created = false
      }
      context.stopService(Intent(context, PressayAudioForegroundService::class.java))
    }

    fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT < 26) return
      val strings = PressayNativeStrings(context)
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.createNotificationChannel(
        NotificationChannel(
          CHANNEL_ID,
          strings.get(R.string.recording_channel_name),
          NotificationManager.IMPORTANCE_LOW
        )
      )
    }
  }
}
