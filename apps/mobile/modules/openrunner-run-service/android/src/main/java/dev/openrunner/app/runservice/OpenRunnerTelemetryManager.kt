package dev.openrunner.app.runservice

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.GnssStatus
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Hardware GNSS + IMU sensor telemetry manager for sports-watch-grade live running accuracy:
 * - Monitors GnssStatus satellite count, used-in-fix count, CN0 dB-Hz signal strength, and L5/E5a dual-band lock
 * - Captures native Android Location.speedAccuracyMetersPerSecond & hardware Doppler speed (stripped by expo-location)
 * - Runs ultra-low-power hardware TYPE_STEP_DETECTOR (with automatic TYPE_ACCELEROMETER footstrike fallback)
 *   for instant real-time running cadence (SPM) and stationary anti-drift verification.
 */
class OpenRunnerTelemetryManager(private val appContext: Context) {
  private val lock = Any()
  private val mainHandler = Handler(Looper.getMainLooper())

  private var started = false
  var onNativeLocation: ((Map<String, Any?>) -> Unit)? = null
  private var sensorManager: SensorManager? = null
  private var locationManager: LocationManager? = null
  private var gnssCallback: GnssStatus.Callback? = null
  private var gpsListener: LocationListener? = null
  private var stepListener: SensorEventListener? = null
  private var accelListener: SensorEventListener? = null

  // GNSS constellation metrics
  private var satellitesInView = 0
  private var satellitesUsed = 0
  private var avgCn0DbHz = 0.0
  private var hasDualBandL5 = false
  private var lastGnssStatusElapsedMs = 0L

  // Native GPS hardware fix precision metrics
  private var nativeLat: Double? = null
  private var nativeLon: Double? = null
  private var nativeAltitudeM: Double? = null
  private var nativeSpeedMps: Double? = null
  private var nativeSpeedAccuracyMps: Double? = null
  private var nativeAccuracyM: Double? = null
  private var nativeVerticalAccuracyM: Double? = null
  private var nativeBearingDeg: Double? = null
  private var nativeFixWallMs: Long = 0L
  private var nativeFixElapsedMs: Long = 0L

  // IMU step & cadence state
  private val stepTimestampsMs = ArrayDeque<Long>()
  private var sessionSteps = 0
  private var lastStepElapsedMs = 0L
  private var lastHwStepElapsedMs = 0L
  private var hardwareStepDetectorAvailable = false
  private var hardwareStepDetectorFired = false
  private var cadenceSource = "none"

  // Accelerometer footstrike fallback state (used only when hardware step detector is unavailable/unpermitted)
  private var accelGravityEma = 9.81
  private var accelDynSmooth = 0.0
  private var accelWasAboveThreshold = false
  private var accelLastPeakElapsedMs = 0L

  fun start(enableGnss: Boolean, enableImu: Boolean): Boolean {
    synchronized(lock) {
      stopLocked()
      started = true
      resetSessionMetricsLocked()

      if (enableImu) {
        startImuLocked()
      }
      if (enableGnss) {
        startGnssLocked()
      }
      return true
    }
  }

  fun stop() {
    synchronized(lock) {
      stopLocked()
    }
  }

  fun getSnapshot(): Map<String, Any?> {
    synchronized(lock) {
      val nowElapsed = SystemClock.elapsedRealtime()
      pruneStepsLocked(nowElapsed)

      val msSinceLastStep = if (lastStepElapsedMs > 0L) nowElapsed - lastStepElapsedMs else Long.MAX_VALUE
      val recent4sCount = stepTimestampsMs.count { nowElapsed - it <= 4000L }
      val isStepping = msSinceLastStep <= 2600L && recent4sCount >= 2
      val cadenceSpm = if (isStepping) computeMedianCadenceLocked(nowElapsed) else 0.0

      val gnssFresh = lastGnssStatusElapsedMs > 0L && (nowElapsed - lastGnssStatusElapsedMs) <= 8000L
      val fixFresh = nativeFixElapsedMs > 0L && (nowElapsed - nativeFixElapsedMs) <= 4500L

      val signalBars = computeSignalBarsLocked(
        satUsed = if (gnssFresh) satellitesUsed else 0,
        cn0 = if (gnssFresh) avgCn0DbHz else 0.0,
        accM = if (fixFresh) nativeAccuracyM else null,
      )

      return mapOf(
        "active" to started,
        "satellitesInView" to if (gnssFresh) satellitesInView else 0,
        "satellitesUsed" to if (gnssFresh) satellitesUsed else 0,
        "avgCn0DbHz" to if (gnssFresh) ((avgCn0DbHz * 10.0).roundToInt() / 10.0) else 0.0,
        "hasDualBandL5" to (gnssFresh && hasDualBandL5),
        "signalBars" to signalBars,
        "nativeLat" to if (fixFresh) nativeLat else null,
        "nativeLon" to if (fixFresh) nativeLon else null,
        "nativeAltitudeM" to if (fixFresh) nativeAltitudeM else null,
        "nativeSpeedMps" to if (fixFresh) nativeSpeedMps else null,
        "nativeSpeedAccuracyMps" to if (fixFresh) nativeSpeedAccuracyMps else null,
        "nativeAccuracyM" to if (fixFresh) nativeAccuracyM else null,
        "nativeVerticalAccuracyM" to if (fixFresh) nativeVerticalAccuracyM else null,
        "nativeBearingDeg" to if (fixFresh) nativeBearingDeg else null,
        "nativeFixAgeMs" to if (nativeFixElapsedMs > 0L) (nowElapsed - nativeFixElapsedMs).toDouble() else null,
        "nativeFixWallMs" to if (fixFresh) nativeFixWallMs.toDouble() else null,
        "cadenceSpm" to ((cadenceSpm * 10.0).roundToInt() / 10.0),
        "isStepping" to isStepping,
        "msSinceLastStep" to if (lastStepElapsedMs > 0L) msSinceLastStep.toDouble() else null,
        "sessionSteps" to sessionSteps,
        "cadenceSource" to cadenceSource,
        "imuAvailable" to (stepListener != null || accelListener != null),
      )
    }
  }

  private fun resetSessionMetricsLocked() {
    satellitesInView = 0
    satellitesUsed = 0
    avgCn0DbHz = 0.0
    hasDualBandL5 = false
    lastGnssStatusElapsedMs = 0L

    nativeLat = null
    nativeLon = null
    nativeAltitudeM = null
    nativeSpeedMps = null
    nativeSpeedAccuracyMps = null
    nativeAccuracyM = null
    nativeVerticalAccuracyM = null
    nativeBearingDeg = null
    nativeFixWallMs = 0L
    nativeFixElapsedMs = 0L

    stepTimestampsMs.clear()
    sessionSteps = 0
    lastStepElapsedMs = 0L
    lastHwStepElapsedMs = 0L
    hardwareStepDetectorAvailable = false
    hardwareStepDetectorFired = false
    cadenceSource = "none"

    accelGravityEma = 9.81
    accelDynSmooth = 0.0
    accelWasAboveThreshold = false
    accelLastPeakElapsedMs = 0L
  }

  private fun hasFineLocationPermission(): Boolean {
    return appContext.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
      PackageManager.PERMISSION_GRANTED
  }

  private fun hasActivityRecognitionPermission(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true
    return appContext.checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) ==
      PackageManager.PERMISSION_GRANTED
  }

  private fun startImuLocked() {
    val sm = appContext.getSystemService(Context.SENSOR_SERVICE) as? SensorManager ?: return
    sensorManager = sm

    val stepSensor = sm.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR)
    if (stepSensor != null && hasActivityRecognitionPermission()) {
      hardwareStepDetectorAvailable = true
      val listener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
          val nowElapsed = SystemClock.elapsedRealtime()
          synchronized(lock) {
            if (!started) return
            hardwareStepDetectorFired = true
            lastHwStepElapsedMs = nowElapsed
            cadenceSource = "hardware_step_detector"
            // Keep accelerometer listener alive as automatic fallback if OEM batches TYPE_STEP_DETECTOR
            recordStepLocked(nowElapsed)
          }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
      }
      try {
        if (sm.registerListener(listener, stepSensor, SensorManager.SENSOR_DELAY_FASTEST)) {
          stepListener = listener
          cadenceSource = "hardware_step_detector"
        }
      } catch (_: Throwable) {
        stepListener = null
      }
    }

    // Register lightweight accelerometer footstrike fallback if hardware step detector isn't active yet
    val accelSensor = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
    if (accelSensor != null) {
      val aListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
          if (event.values.size < 3) return
          val x = event.values[0].toDouble()
          val y = event.values[1].toDouble()
          val z = event.values[2].toDouble()
          val mag = sqrt(x * x + y * y + z * z)
          val nowElapsed = SystemClock.elapsedRealtime()

          synchronized(lock) {
            if (!started) return
            if (hardwareStepDetectorFired && (nowElapsed - lastHwStepElapsedMs) <= 2200L) return
            accelGravityEma = 0.90 * accelGravityEma + 0.10 * mag
            val dyn = mag - accelGravityEma
            accelDynSmooth = 0.62 * accelDynSmooth + 0.38 * dyn

            // Running/walking footstrike peak detector with 255ms refractory window (max ~235 spm)
            val threshold = 1.65
            val releaseThreshold = 0.65
            if (!accelWasAboveThreshold && accelDynSmooth >= threshold) {
              if (nowElapsed - accelLastPeakElapsedMs >= 255L) {
                accelLastPeakElapsedMs = nowElapsed
                cadenceSource = "accelerometer_imu"
                recordStepLocked(nowElapsed)
              }
              accelWasAboveThreshold = true
            } else if (accelWasAboveThreshold && accelDynSmooth <= releaseThreshold) {
              accelWasAboveThreshold = false
            }
          }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
      }
      try {
        if (sm.registerListener(aListener, accelSensor, SensorManager.SENSOR_DELAY_GAME)) {
          accelListener = aListener
          if (cadenceSource == "none") {
            cadenceSource = "accelerometer_imu"
          }
        }
      } catch (_: Throwable) {
        accelListener = null
      }
    }
  }

  @SuppressLint("MissingPermission")
  private fun startGnssLocked() {
    if (!hasFineLocationPermission()) return
    val lm = appContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return
    locationManager = lm

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      val cb = object : GnssStatus.Callback() {
        override fun onSatelliteStatusChanged(status: GnssStatus) {
          val total = status.satelliteCount
          var used = 0
          var cn0Sum = 0.0
          var cn0Count = 0
          var l5Detected = false

          for (i in 0 until total) {
            val isUsed = status.usedInFix(i)
            val cn0 = status.getCn0DbHz(i)
            if (isUsed) {
              used++
              if (cn0 > 0f) {
                cn0Sum += cn0.toDouble()
                cn0Count++
              }
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && status.hasCarrierFrequencyHz(i)) {
                val freqHz = status.getCarrierFrequencyHz(i)
                // L5 / E5a / B2a dual-frequency band (~1176.45 MHz)
                if (freqHz in 1_150_000_000f..1_230_000_000f) {
                  l5Detected = true
                }
              }
            }
          }

          synchronized(lock) {
            if (!started) return
            satellitesInView = total
            satellitesUsed = used
            avgCn0DbHz = if (cn0Count > 0) cn0Sum / cn0Count else 0.0
            hasDualBandL5 = l5Detected
            lastGnssStatusElapsedMs = SystemClock.elapsedRealtime()
          }
        }
      }
      gnssCallback = cb

      mainHandler.post {
        try {
          if (!started) return@post
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            lm.registerGnssStatusCallback(appContext.mainExecutor, cb)
          } else {
            @Suppress("DEPRECATION")
            lm.registerGnssStatusCallback(cb, mainHandler)
          }
        } catch (_: Throwable) {
          // Ignore on devices without GNSS status permission/support
        }
      }
    }

    // Native GPS_PROVIDER listener to extract Location.speedAccuracyMetersPerSecond (API 26+)
    val locListener = object : LocationListener {
      override fun onLocationChanged(loc: Location) {
        val nowElapsed = SystemClock.elapsedRealtime()
        val payload: Map<String, Any?>? = synchronized(lock) {
          if (!started) return@synchronized null
          nativeLat = loc.latitude
          nativeLon = loc.longitude
          nativeAltitudeM = if (loc.hasAltitude()) loc.altitude else null
          nativeAccuracyM = if (loc.hasAccuracy()) loc.accuracy.toDouble() else null
          nativeSpeedMps = if (loc.hasSpeed()) loc.speed.toDouble() else null
          nativeBearingDeg = if (loc.hasBearing()) loc.bearing.toDouble() else null
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nativeSpeedAccuracyMps =
              if (loc.hasSpeedAccuracy()) loc.speedAccuracyMetersPerSecond.toDouble() else null
            nativeVerticalAccuracyM =
              if (loc.hasVerticalAccuracy()) loc.verticalAccuracyMeters.toDouble() else null
          }
          nativeFixWallMs = loc.time
          nativeFixElapsedMs = nowElapsed

          mapOf(
            "timestampMs" to loc.time.toDouble(),
            "lat" to loc.latitude,
            "lon" to loc.longitude,
            "elevationM" to (if (loc.hasAltitude()) loc.altitude else 0.0),
            "accuracyM" to (if (loc.hasAccuracy()) loc.accuracy.toDouble() else 12.0),
            "speedMps" to nativeSpeedMps,
            "speedAccuracyMps" to nativeSpeedAccuracyMps,
            "headingDeg" to nativeBearingDeg,
          )
        }
        if (payload != null) {
          onNativeLocation?.invoke(payload)
        }
      }

      @Deprecated("Deprecated in Java")
      override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
      override fun onProviderEnabled(provider: String) {}
      override fun onProviderDisabled(provider: String) {}
    }
    gpsListener = locListener

    mainHandler.post {
      try {
        if (!started) return@post
        if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
          lm.requestLocationUpdates(
            LocationManager.GPS_PROVIDER,
            1000L,
            0f,
            locListener,
            Looper.getMainLooper(),
          )
        }
      } catch (_: Throwable) {
        // Ignore if GPS provider is unavailable
      }
    }
  }

  private fun stopLocked() {
    started = false
    val sm = sensorManager
    stepListener?.let { l ->
      try {
        sm?.unregisterListener(l)
      } catch (_: Throwable) {
      }
    }
    accelListener?.let { l ->
      try {
        sm?.unregisterListener(l)
      } catch (_: Throwable) {
      }
    }
    stepListener = null
    accelListener = null

    val lm = locationManager
    val cb = gnssCallback
    val gl = gpsListener
    gnssCallback = null
    gpsListener = null

    if (lm != null && (cb != null || gl != null)) {
      mainHandler.post {
        if (cb != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
          try {
            lm.unregisterGnssStatusCallback(cb)
          } catch (_: Throwable) {
          }
        }
        if (gl != null) {
          try {
            lm.removeUpdates(gl)
          } catch (_: Throwable) {
          }
        }
      }
    }
  }

  private fun recordStepLocked(nowElapsedMs: Long) {
    if (lastStepElapsedMs > 0L && nowElapsedMs - lastStepElapsedMs < 220L) {
      return
    }
    lastStepElapsedMs = nowElapsedMs
    sessionSteps++
    stepTimestampsMs.addLast(nowElapsedMs)
    pruneStepsLocked(nowElapsedMs)
  }

  private fun pruneStepsLocked(nowElapsedMs: Long) {
    val cutoff = nowElapsedMs - 10_000L
    while (stepTimestampsMs.isNotEmpty() && stepTimestampsMs.first() < cutoff) {
      stepTimestampsMs.removeFirst()
    }
  }

  private fun computeMedianCadenceLocked(nowElapsedMs: Long): Double {
    val windowCutoff = nowElapsedMs - 6500L
    val recent = stepTimestampsMs.filter { it >= windowCutoff }
    if (recent.size < 3) return 0.0

    val intervals = ArrayList<Long>(recent.size - 1)
    for (i in 1 until recent.size) {
      val dt = recent[i] - recent[i - 1]
      if (dt in 240L..980L) {
        intervals.add(dt)
      }
    }
    if (intervals.size < 2) return 0.0
    intervals.sort()
    val mid = intervals.size / 2
    val medianMs = if (intervals.size % 2 == 1) {
      intervals[mid].toDouble()
    } else {
      (intervals[mid - 1] + intervals[mid]) / 2.0
    }
    if (medianMs <= 0.0) return 0.0
    return (60_000.0 / medianMs).coerceIn(60.0, 230.0)
  }

  private fun computeSignalBarsLocked(satUsed: Int, cn0: Double, accM: Double?): Int {
    if (accM != null) {
      if (accM <= 6.0 && (satUsed >= 8 || satUsed == 0)) return 4
      if (accM <= 12.0) return 3
      if (accM <= 20.0) return 2
      return 1
    }
    if (satUsed >= 10 && cn0 >= 28.0) return 4
    if (satUsed >= 6 && cn0 >= 22.0) return 3
    if (satUsed >= 4) return 2
    if (satUsed >= 1) return 1
    return 0
  }
}
