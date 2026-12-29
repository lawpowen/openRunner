package dev.openrunner.app.runservice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * Sticky Android Foreground Service keeping CPU timers, treadmill pacing,
 * voice coaching, and live lock-screen workout telemetry alive while the screen is off.
 */
class OpenRunnerRunForegroundService : Service() {
  companion object {
    const val CHANNEL_ID = "openrunner_live_run"
    const val NOTIFICATION_ID = 41029
    const val ACTION_START = "dev.openrunner.app.runservice.START"
    const val ACTION_UPDATE = "dev.openrunner.app.runservice.UPDATE"
    const val ACTION_STOP = "dev.openrunner.app.runservice.STOP"
    const val EXTRA_TITLE = "title"
    const val EXTRA_BODY = "body"
    private const val MAX_WAKELOCK_MS = 6L * 60L * 60L * 1000L // 6-hour safety ceiling

    @Volatile
    var isRunning: Boolean = false
      private set
  }

  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    ensureNotificationChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action ?: ACTION_START
    if (action == ACTION_STOP) {
      stopForegroundSafely()
      releaseWakeLock()
      isRunning = false
      stopSelf()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() }
      ?: "openRunner 跑步记录中"
    val body = intent?.getStringExtra(EXTRA_BODY)?.takeIf { it.isNotBlank() }
      ?: "锁屏后台定位与语音带跑运行中"

    ensureNotificationChannel()
    acquireWakeLock()

    val notification = buildNotification(title, body)
    if (!isRunning || action == ACTION_START) {
      startForegroundCompat(notification)
      isRunning = true
    } else {
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.notify(NOTIFICATION_ID, notification)
    }

    return START_STICKY
  }

  override fun onDestroy() {
    isRunning = false
    releaseWakeLock()
    super.onDestroy()
  }

  private fun startForegroundCompat(notification: Notification) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (_: Throwable) {
      try {
        startForeground(NOTIFICATION_ID, notification)
      } catch (_: Throwable) {
        // Ignore if OS rejects background start during rapid teardown
      }
    }
  }

  private fun stopForegroundSafely() {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(true)
      }
    } catch (_: Throwable) {
      // Ignore
    }
  }

  private fun ensureNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (nm.getNotificationChannel(CHANNEL_ID) != null) return

    val channel = NotificationChannel(
      CHANNEL_ID,
      "跑步后台记录与语音带跑",
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      description = "锁屏跑步期间保持 GPS、配速计时与实时语音教练持续运行"
      setShowBadge(false)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    nm.createNotificationChannel(channel)
  }

  private fun buildNotification(title: String, body: String): Notification {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or
      (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
    val contentIntent = launchIntent?.let {
      PendingIntent.getActivity(this, 0, it, pendingFlags)
    }

    val smallIcon = applicationInfo.icon.takeIf { it != 0 }
      ?: android.R.drawable.ic_media_play

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }

    builder
      .setContentTitle(title)
      .setContentText(body)
      .setSmallIcon(smallIcon)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_WORKOUT)
      .setVisibility(Notification.VISIBILITY_PUBLIC)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    if (contentIntent != null) {
      builder.setContentIntent(contentIntent)
    }

    return builder.build()
  }

  private fun acquireWakeLock() {
    try {
      if (wakeLock?.isHeld == true) return
      val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
      val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "openRunner:LiveRunWakeLock")
      wl.setReferenceCounted(false)
      wl.acquire(MAX_WAKELOCK_MS)
      wakeLock = wl
    } catch (_: Throwable) {
      // Ignore WakeLock errors on restricted OEM builds
    }
  }

  private fun releaseWakeLock() {
    try {
      wakeLock?.let { wl ->
        if (wl.isHeld) {
          wl.release()
        }
      }
    } catch (_: Throwable) {
      // Ignore
    } finally {
      wakeLock = null
    }
  }
}
