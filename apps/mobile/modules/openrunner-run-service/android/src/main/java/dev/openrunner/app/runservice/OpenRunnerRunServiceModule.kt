package dev.openrunner.app.runservice

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.view.WindowManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OpenRunnerRunServiceModule : Module() {
  private var telemetryManager: OpenRunnerTelemetryManager? = null

  private fun getOrCreateTelemetryManager(): OpenRunnerTelemetryManager? {
    val ctx = appContext.reactContext?.applicationContext ?: return null
    val existing = telemetryManager
    if (existing != null) return existing
    val created = OpenRunnerTelemetryManager(ctx)
    created.onNativeLocation = { payload ->
      try {
        sendEvent("onNativeLocation", payload)
      } catch (_: Throwable) {
        // Ignore event emission errors when JS bridge is tearing down
      }
    }
    created.onNativeFusionFrame = { payload ->
      try {
        sendEvent("onNativeFusionFrame", payload)
      } catch (_: Throwable) {
        // Ignore event emission errors when JS bridge is tearing down
      }
    }
    telemetryManager = created
    return created
  }

  override fun definition() = ModuleDefinition {
    Name("OpenRunnerRunService")

    Events("onNativeLocation", "onNativeFusionFrame")

    OnDestroy {
      telemetryManager?.stop()
    }

    AsyncFunction("startServiceAsync") { title: String, body: String ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context unavailable")
      val intent = Intent(context, OpenRunnerRunForegroundService::class.java).apply {
        action = OpenRunnerRunForegroundService.ACTION_START
        putExtra(OpenRunnerRunForegroundService.EXTRA_TITLE, title)
        putExtra(OpenRunnerRunForegroundService.EXTRA_BODY, body)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
      return@AsyncFunction true
    }

    AsyncFunction("updateNotificationAsync") { title: String, body: String ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      if (!OpenRunnerRunForegroundService.isRunning) {
        return@AsyncFunction false
      }
      val intent = Intent(context, OpenRunnerRunForegroundService::class.java).apply {
        action = OpenRunnerRunForegroundService.ACTION_UPDATE
        putExtra(OpenRunnerRunForegroundService.EXTRA_TITLE, title)
        putExtra(OpenRunnerRunForegroundService.EXTRA_BODY, body)
      }
      try {
        context.startService(intent)
        return@AsyncFunction true
      } catch (_: Throwable) {
        return@AsyncFunction false
      }
    }

    AsyncFunction("stopServiceAsync") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      val intent = Intent(context, OpenRunnerRunForegroundService::class.java).apply {
        action = OpenRunnerRunForegroundService.ACTION_STOP
      }
      try {
        context.stopService(intent)
      } catch (_: Throwable) {
        try {
          context.startService(intent)
        } catch (_: Throwable) {
          // Ignore
        }
      }
      return@AsyncFunction true
    }

    AsyncFunction("setKeepScreenOnAsync") { keepOn: Boolean ->
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      activity.runOnUiThread {
        try {
          if (keepOn) {
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
          } else {
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
          }
        } catch (_: Throwable) {
          // Ignore window flag errors
        }
      }
      return@AsyncFunction true
    }

    AsyncFunction("isIgnoringBatteryOptimizationsAsync") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return@AsyncFunction true
      val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        ?: return@AsyncFunction false
      return@AsyncFunction pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    AsyncFunction("hasNotificationPermissionAsync") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return@AsyncFunction true
      return@AsyncFunction context.checkSelfPermission(
        Manifest.permission.POST_NOTIFICATIONS,
      ) == PackageManager.PERMISSION_GRANTED
    }

    AsyncFunction("hasActivityRecognitionPermissionAsync") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return@AsyncFunction true
      return@AsyncFunction context.checkSelfPermission(
        Manifest.permission.ACTIVITY_RECOGNITION,
      ) == PackageManager.PERMISSION_GRANTED
    }

    AsyncFunction("startTelemetrySensorsAsync") { enableGnss: Boolean, enableImu: Boolean, carryMode: String? ->
      val mgr = getOrCreateTelemetryManager() ?: return@AsyncFunction false
      return@AsyncFunction try {
        mgr.start(enableGnss, enableImu, carryMode)
      } catch (_: Throwable) {
        false
      }
    }

    AsyncFunction("setCarryModePreferenceAsync") { carryMode: String ->
      return@AsyncFunction try {
        telemetryManager?.setCarryModePreference(carryMode)
        true
      } catch (_: Throwable) {
        false
      }
    }

    AsyncFunction("stopTelemetrySensorsAsync") {
      try {
        telemetryManager?.stop()
      } catch (_: Throwable) {
        // Ignore teardown errors
      }
      return@AsyncFunction true
    }

    AsyncFunction("getTelemetrySnapshotAsync") {
      val mgr = telemetryManager ?: return@AsyncFunction emptyMap<String, Any?>()
      return@AsyncFunction try {
        mgr.getSnapshot()
      } catch (_: Throwable) {
        emptyMap<String, Any?>()
      }
    }

    AsyncFunction("readBufferedFramesAfterAsync") { lastSeq: Double ->
      val mgr = telemetryManager ?: return@AsyncFunction emptyList<Map<String, Any?>>()
      return@AsyncFunction try {
        val cursor = if (lastSeq.isNaN() || lastSeq < 0.0) -1L else lastSeq.toLong()
        mgr.readFramesAfter(cursor)
      } catch (_: Throwable) {
        emptyList<Map<String, Any?>>()
      }
    }

    AsyncFunction("drainBufferedLocationsAsync") {
      val mgr = telemetryManager ?: return@AsyncFunction emptyList<Map<String, Any?>>()
      return@AsyncFunction try {
        mgr.drainBufferedLocations()
      } catch (_: Throwable) {
        emptyList<Map<String, Any?>>()
      }
    }

    AsyncFunction("openBatteryOptimizationSettingsAsync") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      val pkg = context.packageName
      val candidates = mutableListOf<Intent>()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        candidates.add(
          Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
            data = Uri.parse("package:$pkg")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          },
        )
        candidates.add(
          Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          },
        )
      }
      candidates.add(
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.parse("package:$pkg")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )

      for (intent in candidates) {
        try {
          context.startActivity(intent)
          return@AsyncFunction true
        } catch (_: Throwable) {
          // Try next fallback intent
        }
      }
      return@AsyncFunction false
    }

    AsyncFunction("openAppSettingsAsync") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      return@AsyncFunction try {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.parse("package:${context.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        true
      } catch (_: Throwable) {
        false
      }
    }
  }
}
