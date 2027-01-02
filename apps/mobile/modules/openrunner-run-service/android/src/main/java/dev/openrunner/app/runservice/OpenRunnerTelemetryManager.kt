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
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import java.util.Arrays
import java.util.UUID
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Hardware GNSS + IMU sensor telemetry manager for sports-watch-grade live running accuracy:
 * - Monitors GnssStatus satellite count, unique used-in-fix satellites, top-4 CN0 dB-Hz and L5/E5a dual-band lock
 * - Captures native Android Location.speedAccuracyMetersPerSecond & hardware Doppler speed (stripped by expo-location)
 * - Runs ultra-low-power hardware TYPE_STEP_DETECTOR with an orientation-invariant vertical-acceleration
 *   bandpass footstrike fallback (rear-waistband / pocket / hand) for real-time cadence (SPM).
 * - Fuses TYPE_GAME_ROTATION_VECTOR (fallbacks: TYPE_GRAVITY, LPF accelerometer) gravity up-vector with the
 *   gyroscope into a CCW ENU yaw rate / per-window heading delta, plus optional barometric relative altitude.
 * - Emits an immutable, sequenced 1 Hz fusion frame from an independent monotonic scheduler (even when GNSS
 *   is silent, e.g. in tunnels) into a 600-slot non-destructive ring buffer (10 minutes of history).
 *
 * Threading: all high-rate sensor callbacks and the 1 Hz scheduler run on the dedicated "openrunner-imu"
 * HandlerThread. Sensor callbacks are allocation-free (primitive fields / fixed primitive arrays only) and never
 * retain the reusable SensorEvent reference.
 */
class OpenRunnerTelemetryManager(private val appContext: Context) {
  companion object {
    private const val GRAVITY_MPS2 = 9.80665
    private const val TWO_PI = 2.0 * PI

    private const val FRAME_RING_CAPACITY = 600
    private const val FRAME_INTERVAL_MS = 1000L
    private const val FRESH_GNSS_MS = 2500L

    private const val STEP_RING_CAPACITY = 64
    private const val RMS_RING_CAPACITY = 512
    private const val RMS_WINDOW_MS = 1500L
    private const val SYMMETRY_RING_CAPACITY = 8

    private const val HW_STEP_QUIET_MS = 1500L
    private const val PEAK_REFRACTORY_MS = 235L
    private const val PEAK_MIN_THRESHOLD_MPS2 = 0.55
    private const val BP_WARMUP_SAMPLES = 12

    private const val MIN_DT_S = 0.005
    private const val MAX_DT_S = 0.080
    private const val GAP_RESET_NS = 250_000_000L

    // Step cascade: 2nd-order Butterworth HP (1.25 Hz) + 4th-order Butterworth LP (4.3 Hz)
    private const val STEP_HP_HZ = 1.25
    private const val STEP_LP_HZ = 4.3
    private const val BUTTER_Q2 = 0.70710678
    private const val BUTTER_Q4_A = 0.54119610
    private const val BUTTER_Q4_B = 1.30656296

    // Broadband impact filter (unconditionally stable 1st-order exponential 0.8-12 Hz)
    private const val IMPACT_HP_HZ = 0.8
    private const val IMPACT_LP_HZ = 12.0
    private const val HIGH_BAND_HP_HZ = 2.3

    // Handling transient gate
    private const val UP_SLOW_LPF_HZ = 0.8
    private const val UP_REF_CAPACITY = 32
    private const val UP_REF_MIN_AGE_MS = 200L
    private const val UP_REF_MAX_AGE_MS = 1200L
    private const val HANDLING_TILT_COS = 0.81915204 // cos(35 deg)
    private const val HANDLING_PERP_GYRO_RAD_S = 4.5
    private const val HANDLING_PERP_GYRO_MS = 150L
    private const val HANDLING_GATE_MS = 3500L
    private const val INITIAL_SETTLING_MS = 6500L

    private const val ACCEL_UP_LPF_HZ = 0.25
    private const val TURNING_YAW_RATE = 0.12
    private const val YAW_LPF_HZ = 0.9
    private const val BARO_LPF_HZ = 0.1
    private const val BARO_STALE_MS = 10_000L

    private const val UP_FRESH_MS = 1000L
    private const val GYRO_STALE_MS = 500L

    private const val UP_SRC_NONE = 0
    private const val UP_SRC_GAME_ROTATION = 1
    private const val UP_SRC_GRAVITY = 2
    private const val UP_SRC_ACCEL_LPF = 3

    private const val MAX_GNSS_SLOTS = 256

    private const val CARRY_UNKNOWN = "unknown"
    private const val CARRY_PELVIS = "pelvis_pocket"
    private const val CARRY_ARM = "arm_or_hand"

    private const val PREF_AUTO = "auto"
    private const val PREF_REAR_POCKET = "rear_pocket"
    private const val PREF_ARMBAND = "armband"
    private const val PREF_HANDHELD = "handheld"
  }

  private val lock = Any()
  private val mainHandler = Handler(Looper.getMainLooper())

  private var started = false
  private var generation = 0
  var onNativeLocation: ((Map<String, Any?>) -> Unit)? = null
  var onNativeFusionFrame: ((Map<String, Any?>) -> Unit)? = null
  private var sensorManager: SensorManager? = null
  private var locationManager: LocationManager? = null
  private var gnssCallback: GnssStatus.Callback? = null
  private var gpsListener: LocationListener? = null
  private var stepListener: SensorEventListener? = null
  private var fusionListener: SensorEventListener? = null

  // Dedicated IMU / scheduler thread
  private var imuThread: HandlerThread? = null
  private var imuHandler: Handler? = null
  private var tickRunnable: Runnable? = null
  private var nextTickUptimeMs = 0L

  // Sensor availability
  private var accelRegistered = false
  private var gyroRegistered = false
  private var gameRotationRegistered = false
  private var gravityRegistered = false
  private var baroRegistered = false

  // GNSS constellation metrics
  private var satellitesInView = 0
  private var satellitesUsed = 0
  private var avgCn0DbHz = 0.0
  private var hasDualBandL5 = false
  private var top4AvgCn0DbHz = 0.0
  private var top4Valid = false
  private var l5UsedCount = 0
  private var lastGnssStatusElapsedMs = 0L
  // Preallocated GNSS dedup scratch (touched only on the GNSS callback thread)
  private val gnssKeys = IntArray(MAX_GNSS_SLOTS)
  private val gnssCn0 = FloatArray(MAX_GNSS_SLOTS)
  private val gnssL5 = BooleanArray(MAX_GNSS_SLOTS)
  private val gnssSortScratch = FloatArray(MAX_GNSS_SLOTS)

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
  // Monotonic (elapsedRealtime-based) fix time, from Location.elapsedRealtimeNanos
  private var nativeFixElapsedMs: Long = 0L

  // IMU step & cadence state (fixed primitive ring, no boxing)
  private val stepRing = LongArray(STEP_RING_CAPACITY)
  private var stepHead = 0
  private var stepCount = 0
  private val cadenceScratch = LongArray(STEP_RING_CAPACITY)
  private var sessionSteps = 0
  private var lastStepElapsedMs = 0L
  private var lastHwStepElapsedMs = 0L
  private var lastAccelStepElapsedMs = 0L
  private var prevAccelEventMs = 0L
  private var prevAccelDtMs = 0.0
  private var hardwareStepDetectorAvailable = false
  private var hardwareStepDetectorFired = false
  private var cadenceSource = "none"
  private var outCadenceSpm = 0.0
  private var outIsStepping = false

  // Gravity up-vector (body frame) per source
  private var grvUx = 0.0
  private var grvUy = 0.0
  private var grvUz = 1.0
  private var grvElapsedMs = 0L
  private var gravUx = 0.0
  private var gravUy = 0.0
  private var gravUz = 1.0
  private var gravElapsedMs = 0L
  private var accelLpfX = 0.0
  private var accelLpfY = 0.0
  private var accelLpfZ = GRAVITY_MPS2
  private var accelLpfInit = false
  private var upUx = 0.0
  private var upUy = 0.0
  private var upUz = 1.0
  private var upSource = UP_SRC_NONE

  // Step cascade: 2nd-order Butterworth HP (1.25 Hz) + 4th-order Butterworth LP (4.3 Hz)
  private var accelLastTsNs = 0L
  private var bpCoefDt = -1.0
  private var hpB0 = 0.0; private var hpB1 = 0.0; private var hpB2 = 0.0; private var hpA1 = 0.0; private var hpA2 = 0.0
  private var lp1B0 = 0.0; private var lp1B1 = 0.0; private var lp1B2 = 0.0; private var lp1A1 = 0.0; private var lp1A2 = 0.0
  private var lp2B0 = 0.0; private var lp2B1 = 0.0; private var lp2B2 = 0.0; private var lp2A1 = 0.0; private var lp2A2 = 0.0
  private var hpX1 = 0.0; private var hpX2 = 0.0; private var hpY1 = 0.0; private var hpY2 = 0.0
  private var lp1X1 = 0.0; private var lp1X2 = 0.0; private var lp1Y1 = 0.0; private var lp1Y2 = 0.0
  private var lp2X1 = 0.0; private var lp2X2 = 0.0; private var lp2Y1 = 0.0; private var lp2Y2 = 0.0
  private var bpWarmup = 0
  private var pkPrev1 = 0.0
  private var pkPrev2 = 0.0
  private var pkArmed = true
  private var lastPeakEventMs = 0L

  // Broadband impact (0.8-12 Hz exponential HP + LP) & high-band harmonic (2.3 Hz HP)
  private var impactFilterInit = false
  private var impactHpBaseline = 0.0
  private var impactLpState = 0.0
  private var highBandInit = false
  private var highBandLpState = 0.0

  // Rolling 1.5 s RMS rings (all primitive, zero allocation)
  private val rmsSq = DoubleArray(RMS_RING_CAPACITY)
  private val rmsTs = LongArray(RMS_RING_CAPACITY)
  private var rmsHead = 0
  private var rmsCount = 0
  private var rmsSum = 0.0
  private var verticalRmsMps2 = 0.0

  private val impactSq = DoubleArray(RMS_RING_CAPACITY)
  private val impactTs = LongArray(RMS_RING_CAPACITY)
  private var impactHead = 0
  private var impactCount = 0
  private var impactSum = 0.0
  private var impactRmsMps2 = 0.0

  private val highBandSq = DoubleArray(RMS_RING_CAPACITY)
  private val highBandTs = LongArray(RMS_RING_CAPACITY)
  private var highBandHead = 0
  private var highBandCount = 0
  private var highBandSum = 0.0
  private var highBandRmsMps2 = 0.0

  private val horizSq = DoubleArray(RMS_RING_CAPACITY)
  private val horizTs = LongArray(RMS_RING_CAPACITY)
  private var horizHead = 0
  private var horizCount = 0
  private var horizSum = 0.0
  private var horizRmsG = 0.0
  private var horizLpfInit = false
  private var horizLpfX = 0.0; private var horizLpfY = 0.0; private var horizLpfZ = 0.0

  private val gyroMagSq = DoubleArray(RMS_RING_CAPACITY)
  private val gyroMagTs = LongArray(RMS_RING_CAPACITY)
  private var gyroMagHead = 0
  private var gyroMagCount = 0
  private var gyroMagSum = 0.0
  private var gyroMagRms = 0.0

  // Handling transient gate & carry mode preference
  private var carryModePreference = PREF_AUTO
  private var sessionStartElapsedMs = 0L
  private var handlingGateUntilMs = 0L
  private var highPerpGyroMs = 0.0
  private var lastCarryInvalidatedElapsedMs = 0L
  private var upSlowInit = false
  private var upSlowX = 0.0; private var upSlowY = 0.0; private var upSlowZ = 1.0
  private val upRefTs = LongArray(UP_REF_CAPACITY)
  private val upRefX = DoubleArray(UP_REF_CAPACITY)
  private val upRefY = DoubleArray(UP_REF_CAPACITY)
  private val upRefZ = DoubleArray(UP_REF_CAPACITY)
  private var upRefHead = 0
  private var upRefCount = 0

  // Step-interval alternating symmetry -> carry mode
  private val symIntervals = DoubleArray(SYMMETRY_RING_CAPACITY)
  private var symPushCount = 0
  private var carryModeHint = CARRY_UNKNOWN

  // Gyro CCW ENU yaw
  private var gyroLastTsNs = 0L
  private var gyroLastElapsedMs = 0L
  private var yawRateRadPerSec = 0.0
  private var windowDeltaHeadingRad = 0.0
  private var windowGyroCoveredS = 0.0
  private var fixDeltaHeadingRad = 0.0
  private var gyroUpQuality = 0.0

  // Barometer
  private var baroInit = false
  private var baroP0 = 0.0
  private var baroLpf = 0.0
  private var baroLastTsNs = 0L
  private var baroLastElapsedMs = 0L
  private var baroRelativeAltM = 0.0

  // 1 Hz fusion frames + 600-slot non-destructive ring
  private var sessionId: String = ""
  private var sequenceNumber = 0L
  private var lastFrameMonoMs = 0L
  private var droppedFrameCount = 0L
  private val frameRing = arrayOfNulls<Map<String, Any?>>(FRAME_RING_CAPACITY)
  private val frameSeqs = LongArray(FRAME_RING_CAPACITY)
  private var frameHead = 0
  private var frameCount = 0
  private var drainCursorSeq = 0L

  private fun normalizeCarryPref(raw: String?): String {
    return when (raw) {
      PREF_REAR_POCKET, PREF_ARMBAND, PREF_HANDHELD -> raw
      else -> PREF_AUTO
    }
  }

  private fun effectiveCarryModeLocked(): String {
    return when (carryModePreference) {
      PREF_REAR_POCKET -> CARRY_PELVIS
      PREF_ARMBAND, PREF_HANDHELD -> CARRY_ARM
      else -> carryModeHint
    }
  }

  private fun isHandlingActiveLocked(nowElapsedMs: Long): Boolean {
    if (nowElapsedMs <= handlingGateUntilMs) return true
    if (carryModePreference != PREF_HANDHELD && sessionStartElapsedMs > 0L) {
      if (nowElapsedMs - sessionStartElapsedMs < INITIAL_SETTLING_MS) return true
    }
    return false
  }

  fun setCarryModePreference(rawMode: String?) {
    synchronized(lock) {
      carryModePreference = normalizeCarryPref(rawMode)
    }
  }

  fun start(enableGnss: Boolean, enableImu: Boolean, carryMode: String? = null): Boolean {
    synchronized(lock) {
      stopLocked()
      started = true
      generation++
      if (carryMode != null) {
        carryModePreference = normalizeCarryPref(carryMode)
      }
      resetSessionMetricsLocked()
      sessionStartElapsedMs = SystemClock.elapsedRealtime()

      val thread = HandlerThread("openrunner-imu")
      thread.start()
      val handler = Handler(thread.looper)
      imuThread = thread
      imuHandler = handler

      if (enableImu) {
        startImuLocked(handler)
      }
      if (enableGnss) {
        startGnssLocked()
      }
      startSchedulerLocked(handler)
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
      computeCadenceStateLocked(nowElapsed)
      val isStepping = outIsStepping
      val cadenceSpm = outCadenceSpm
      val msSinceLastStep = if (lastStepElapsedMs > 0L) nowElapsed - lastStepElapsedMs else Long.MAX_VALUE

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
        "avgCn0DbHz" to if (gnssFresh) round1(avgCn0DbHz) else 0.0,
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
        "cadenceSpm" to round1(cadenceSpm),
        "isStepping" to isStepping,
        "msSinceLastStep" to if (lastStepElapsedMs > 0L) msSinceLastStep.toDouble() else null,
        "sessionSteps" to sessionSteps,
        "cadenceSource" to cadenceSource,
        "imuAvailable" to (stepListener != null || fusionListener != null),
        // Fusion extensions (optional on the JS side)
        "monotonicMs" to nowElapsed.toDouble(),
        "deltaHeadingRad" to if (isHandlingActiveLocked(nowElapsed)) 0.0 else windowDeltaHeadingRad,
        "yawRateRadPerSec" to if (isHandlingActiveLocked(nowElapsed)) 0.0 else yawRateRadPerSec,
        "gyroConfidence" to if (isHandlingActiveLocked(nowElapsed)) 0.0 else computeGyroConfidenceLocked(nowElapsed),
        "verticalOscillationRmsG" to impactRmsMps2 / GRAVITY_MPS2,
        "verticalImpactRmsG" to impactRmsMps2 / GRAVITY_MPS2,
        "carryModeHint" to effectiveCarryModeLocked(),
        "isHandlingTransient" to isHandlingActiveLocked(nowElapsed),
        "top4AvgCn0DbHz" to if (gnssFresh && top4Valid) round1(top4AvgCn0DbHz) else null,
        "l5UsedCount" to if (gnssFresh) l5UsedCount else 0,
        "baroRelativeAltM" to currentBaroAltLocked(nowElapsed),
        "latestFusionSequence" to sequenceNumber.toDouble(),
        "fusionSessionId" to sessionId,
      )
    }
  }

  /** Non-destructive read of buffered 1 Hz fusion frames with sequenceNumber > [lastSequence], oldest first. */
  fun readFramesAfter(lastSequence: Long): List<Map<String, Any?>> {
    synchronized(lock) {
      return readFramesAfterLocked(lastSequence)
    }
  }

  /**
   * Compatibility alias: returns buffered frames not yet returned by a previous drain call. The ring buffer
   * itself is never cleared, so [readFramesAfter] still sees the full 10-minute history.
   */
  fun drainBufferedLocations(): List<Map<String, Any?>> {
    synchronized(lock) {
      val out = readFramesAfterLocked(drainCursorSeq)
      if (out.isNotEmpty()) {
        drainCursorSeq = sequenceNumber
      }
      return out
    }
  }

  private fun readFramesAfterLocked(lastSequence: Long): List<Map<String, Any?>> {
    if (frameCount == 0) return emptyList()
    val out = ArrayList<Map<String, Any?>>(frameCount)
    val start = (frameHead - frameCount + FRAME_RING_CAPACITY) % FRAME_RING_CAPACITY
    for (i in 0 until frameCount) {
      val idx = (start + i) % FRAME_RING_CAPACITY
      if (frameSeqs[idx] > lastSequence) {
        val f = frameRing[idx]
        if (f != null) out.add(f)
      }
    }
    return out
  }

  private fun resetSessionMetricsLocked() {
    satellitesInView = 0
    satellitesUsed = 0
    avgCn0DbHz = 0.0
    hasDualBandL5 = false
    top4AvgCn0DbHz = 0.0
    top4Valid = false
    l5UsedCount = 0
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

    stepHead = 0
    stepCount = 0
    sessionSteps = 0
    lastStepElapsedMs = 0L
    lastHwStepElapsedMs = 0L
    lastAccelStepElapsedMs = 0L
    prevAccelEventMs = 0L
    prevAccelDtMs = 0.0
    hardwareStepDetectorAvailable = false
    hardwareStepDetectorFired = false
    cadenceSource = "none"
    outCadenceSpm = 0.0
    outIsStepping = false

    accelRegistered = false
    gyroRegistered = false
    gameRotationRegistered = false
    gravityRegistered = false
    baroRegistered = false

    grvElapsedMs = 0L
    gravElapsedMs = 0L
    accelLpfInit = false
    accelLpfX = 0.0
    accelLpfY = 0.0
    accelLpfZ = GRAVITY_MPS2
    upUx = 0.0
    upUy = 0.0
    upUz = 1.0
    upSource = UP_SRC_NONE

    accelLastTsNs = 0L
    bpCoefDt = -1.0
    resetBandpassLocked()
    lastPeakEventMs = 0L

    rmsHead = 0
    rmsCount = 0
    rmsSum = 0.0
    verticalRmsMps2 = 0.0
    impactHead = 0; impactCount = 0; impactSum = 0.0; impactRmsMps2 = 0.0
    highBandHead = 0; highBandCount = 0; highBandSum = 0.0; highBandRmsMps2 = 0.0
    horizHead = 0; horizCount = 0; horizSum = 0.0; horizRmsG = 0.0
    horizLpfInit = false; horizLpfX = 0.0; horizLpfY = 0.0; horizLpfZ = 0.0
    gyroMagHead = 0; gyroMagCount = 0; gyroMagSum = 0.0; gyroMagRms = 0.0

    sessionStartElapsedMs = 0L
    handlingGateUntilMs = 0L
    highPerpGyroMs = 0.0
    lastCarryInvalidatedElapsedMs = 0L
    upSlowInit = false; upSlowX = 0.0; upSlowY = 0.0; upSlowZ = 1.0
    upRefHead = 0; upRefCount = 0

    symPushCount = 0
    carryModeHint = CARRY_UNKNOWN

    gyroLastTsNs = 0L
    gyroLastElapsedMs = 0L
    yawRateRadPerSec = 0.0
    windowDeltaHeadingRad = 0.0
    windowGyroCoveredS = 0.0
    fixDeltaHeadingRad = 0.0
    gyroUpQuality = 0.0

    baroInit = false
    baroP0 = 0.0
    baroLpf = 0.0
    baroLastTsNs = 0L
    baroLastElapsedMs = 0L
    baroRelativeAltM = 0.0

    sessionId = UUID.randomUUID().toString()
    sequenceNumber = 0L
    lastFrameMonoMs = 0L
    droppedFrameCount = 0L
    Arrays.fill(frameRing, null)
    frameHead = 0
    frameCount = 0
    drainCursorSeq = 0L
  }

  private fun resetBandpassLocked() {
    hpX1 = 0.0; hpX2 = 0.0; hpY1 = 0.0; hpY2 = 0.0
    lp1X1 = 0.0; lp1X2 = 0.0; lp1Y1 = 0.0; lp1Y2 = 0.0
    lp2X1 = 0.0; lp2X2 = 0.0; lp2Y1 = 0.0; lp2Y2 = 0.0
    impactFilterInit = false; impactHpBaseline = 0.0; impactLpState = 0.0
    highBandInit = false; highBandLpState = 0.0
    bpWarmup = 0
    pkPrev1 = 0.0
    pkPrev2 = 0.0
    pkArmed = true
    prevAccelEventMs = 0L
    prevAccelDtMs = 0.0
  }

  private fun clearYawLocked() {
    yawRateRadPerSec = 0.0
    windowDeltaHeadingRad = 0.0
    windowGyroCoveredS = 0.0
    fixDeltaHeadingRad = 0.0
  }

  private fun triggerHandlingGateLocked(nowMs: Long) {
    handlingGateUntilMs = max(handlingGateUntilMs, nowMs + HANDLING_GATE_MS)
    clearYawLocked()
    if (carryModePreference == PREF_AUTO) {
      carryModeHint = CARRY_UNKNOWN
      symPushCount = 0
      lastCarryInvalidatedElapsedMs = nowMs
    }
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

  private fun startImuLocked(handler: Handler) {
    val sm = appContext.getSystemService(Context.SENSOR_SERVICE) as? SensorManager ?: return
    sensorManager = sm
    val myGen = generation

    val stepSensor = sm.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR)
    if (stepSensor != null && hasActivityRecognitionPermission()) {
      hardwareStepDetectorAvailable = true
      val listener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
          val nowElapsed = SystemClock.elapsedRealtime()
          synchronized(lock) {
            if (!started || myGen != generation) return
            hardwareStepDetectorFired = true
            lastHwStepElapsedMs = nowElapsed
            // Pure fallback when 50 Hz 3D Butterworth accelerometer is unavailable or silent > 3s
            // (with 3s startup warm-up grace so Xiaomi Sensor-Hub quantized 75/150 spm ticks don't hijack start)
            val accelQuiet = if (lastAccelStepElapsedMs == 0L) {
              sessionStartElapsedMs > 0L && (nowElapsed - sessionStartElapsedMs) > 3000L
            } else {
              (nowElapsed - lastAccelStepElapsedMs) > 3000L
            }
            if (!accelRegistered || accelQuiet) {
              cadenceSource = "hardware_step_detector"
              // Use hardware SensorEvent.timestamp so HyperOS/MIUI batched steps aren't collapsed by debounce
              val stepElapsedMs = resolveSensorEventElapsedMs(event.timestamp, nowElapsed)
              recordStepLocked(stepElapsedMs)
            }
          }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
      }
      try {
        if (sm.registerListener(listener, stepSensor, SensorManager.SENSOR_DELAY_FASTEST, handler)) {
          stepListener = listener
          cadenceSource = "hardware_step_detector"
        }
      } catch (_: Throwable) {
        stepListener = null
      }
    }

    // Single allocation-free fusion listener for accel / gyro / rotation / gravity / pressure
    val fListener = object : SensorEventListener {
      override fun onSensorChanged(event: SensorEvent) {
        val v = event.values
        val type = event.sensor.type
        val tsNs = event.timestamp
        val nowMs = SystemClock.elapsedRealtime()
        synchronized(lock) {
          if (!started || myGen != generation) return
          when (type) {
            Sensor.TYPE_ACCELEROMETER -> if (v.size >= 3) {
              onAccelLocked(v[0].toDouble(), v[1].toDouble(), v[2].toDouble(), tsNs, nowMs)
            }
            Sensor.TYPE_GYROSCOPE -> if (v.size >= 3) {
              onGyroLocked(v[0].toDouble(), v[1].toDouble(), v[2].toDouble(), tsNs, nowMs)
            }
            Sensor.TYPE_GAME_ROTATION_VECTOR -> onGameRotationLocked(v, nowMs)
            Sensor.TYPE_GRAVITY -> if (v.size >= 3) {
              onGravityLocked(v[0].toDouble(), v[1].toDouble(), v[2].toDouble(), nowMs)
            }
            Sensor.TYPE_PRESSURE -> if (v.isNotEmpty()) {
              onPressureLocked(v[0].toDouble(), tsNs, nowMs)
            }
          }
        }
      }

      override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }

    fun reg(type: Int, delay: Int): Boolean {
      val s = sm.getDefaultSensor(type) ?: return false
      return try {
        sm.registerListener(fListener, s, delay, handler)
      } catch (_: Throwable) {
        false
      }
    }

    accelRegistered = reg(Sensor.TYPE_ACCELEROMETER, SensorManager.SENSOR_DELAY_GAME)
    gameRotationRegistered = reg(Sensor.TYPE_GAME_ROTATION_VECTOR, SensorManager.SENSOR_DELAY_GAME)
    if (!gameRotationRegistered) {
      gravityRegistered = reg(Sensor.TYPE_GRAVITY, SensorManager.SENSOR_DELAY_GAME)
    }
    gyroRegistered = reg(Sensor.TYPE_GYROSCOPE, SensorManager.SENSOR_DELAY_GAME)
    baroRegistered = reg(Sensor.TYPE_PRESSURE, SensorManager.SENSOR_DELAY_UI)

    if (accelRegistered || gameRotationRegistered || gravityRegistered || gyroRegistered || baroRegistered) {
      fusionListener = fListener
    }
    if (accelRegistered && cadenceSource == "none") {
      cadenceSource = "accelerometer_imu"
    }
  }

  // ---- High-rate sensor math (all called under lock on the imu thread; zero allocations) ----

  private fun onGameRotationLocked(v: FloatArray, nowMs: Long) {
    if (v.size < 3) return
    var qx = v[0].toDouble()
    var qy = v[1].toDouble()
    var qz = v[2].toDouble()
    var qw = if (v.size >= 4) v[3].toDouble() else sqrt(max(0.0, 1.0 - qx * qx - qy * qy - qz * qz))
    val n = sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
    if (n < 1e-6 || n.isNaN()) return
    qx /= n
    qy /= n
    qz /= n
    qw /= n
    // AOSP SensorManager.getRotationMatrixFromVector R[6..8]: world Up expressed in the body frame
    val ux = 2.0 * (qx * qz - qw * qy)
    val uy = 2.0 * (qy * qz + qw * qx)
    val uz = 1.0 - 2.0 * (qx * qx + qy * qy)
    val un = sqrt(ux * ux + uy * uy + uz * uz)
    if (un < 1e-6) return
    grvUx = ux / un
    grvUy = uy / un
    grvUz = uz / un
    grvElapsedMs = nowMs
  }

  private fun onGravityLocked(gx: Double, gy: Double, gz: Double, nowMs: Long) {
    val n = sqrt(gx * gx + gy * gy + gz * gz)
    if (n < 1.0) return
    gravUx = gx / n
    gravUy = gy / n
    gravUz = gz / n
    gravElapsedMs = nowMs
  }

  /** Selects the freshest best-quality up-vector source into upUx/upUy/upUz/upSource. */
  private fun resolveUpLocked(nowMs: Long) {
    if (grvElapsedMs > 0L && nowMs - grvElapsedMs <= UP_FRESH_MS) {
      upUx = grvUx
      upUy = grvUy
      upUz = grvUz
      upSource = UP_SRC_GAME_ROTATION
      return
    }
    if (gravElapsedMs > 0L && nowMs - gravElapsedMs <= UP_FRESH_MS) {
      upUx = gravUx
      upUy = gravUy
      upUz = gravUz
      upSource = UP_SRC_GRAVITY
      return
    }
    if (accelLpfInit) {
      val n = sqrt(accelLpfX * accelLpfX + accelLpfY * accelLpfY + accelLpfZ * accelLpfZ)
      if (n > 1.0) {
        upUx = accelLpfX / n
        upUy = accelLpfY / n
        upUz = accelLpfZ / n
        upSource = UP_SRC_ACCEL_LPF
        return
      }
    }
    upSource = UP_SRC_NONE
  }

  private fun onAccelLocked(ax: Double, ay: Double, az: Double, tsNs: Long, nowMs: Long) {
    var gap = false
    var dt = 0.02
    if (accelLastTsNs == 0L || tsNs <= accelLastTsNs || tsNs - accelLastTsNs > GAP_RESET_NS) {
      gap = true
    } else {
      dt = (tsNs - accelLastTsNs) / 1e9
    }
    accelLastTsNs = tsNs
    if (dt < MIN_DT_S) dt = MIN_DT_S
    if (dt > MAX_DT_S) dt = MAX_DT_S
    val eventMs = tsNs / 1_000_000L

    // Fallback 2 up-vector: 0.25 Hz LPF on the 3D acceleration vector (before normalizing),
    // adaptation slowed 20x while turning so centripetal acceleration does not tilt up.
    if (!accelLpfInit) {
      accelLpfX = ax
      accelLpfY = ay
      accelLpfZ = az
      accelLpfInit = true
    } else {
      var alpha = 1.0 - exp(-TWO_PI * ACCEL_UP_LPF_HZ * dt)
      if (abs(yawRateRadPerSec) > TURNING_YAW_RATE) alpha *= 0.05
      accelLpfX += alpha * (ax - accelLpfX)
      accelLpfY += alpha * (ay - accelLpfY)
      accelLpfZ += alpha * (az - accelLpfZ)
    }

    resolveUpLocked(nowMs)
    if (upSource == UP_SRC_NONE) return

    // Update smoothed gravity-axis reference history continuously (cancels periodic arm swing)
    if (!upSlowInit || gap) {
      upSlowX = upUx; upSlowY = upUy; upSlowZ = upUz
      upSlowInit = true
      upRefHead = 0; upRefCount = 0
      upRefTs[0] = nowMs; upRefX[0] = upSlowX; upRefY[0] = upSlowY; upRefZ[0] = upSlowZ
      upRefHead = 1; upRefCount = 1
    } else {
      val upAlpha = 1.0 - exp(-TWO_PI * UP_SLOW_LPF_HZ * dt)
      val sx = upSlowX + upAlpha * (upUx - upSlowX)
      val sy = upSlowY + upAlpha * (upUy - upSlowY)
      val sz = upSlowZ + upAlpha * (upUz - upSlowZ)
      val sn = sqrt(sx * sx + sy * sy + sz * sz)
      if (sn > 1e-6) {
        upSlowX = sx / sn; upSlowY = sy / sn; upSlowZ = sz / sn
      }
      val newestIdx = (upRefHead - 1 + UP_REF_CAPACITY) % UP_REF_CAPACITY
      if (upRefCount == 0 || nowMs - upRefTs[newestIdx] >= 50L) {
        upRefTs[upRefHead] = nowMs
        upRefX[upRefHead] = upSlowX
        upRefY[upRefHead] = upSlowY
        upRefZ[upRefHead] = upSlowZ
        upRefHead = (upRefHead + 1) % UP_REF_CAPACITY
        if (upRefCount < UP_REF_CAPACITY) upRefCount++
      }
      while (upRefCount > 1) {
        val oldest = (upRefHead - upRefCount + UP_REF_CAPACITY) % UP_REF_CAPACITY
        if (nowMs - upRefTs[oldest] <= UP_REF_MAX_AGE_MS) break
        upRefCount--
      }
      if (upRefCount > 0) {
        val oldest = (upRefHead - upRefCount + UP_REF_CAPACITY) % UP_REF_CAPACITY
        if (nowMs - upRefTs[oldest] >= UP_REF_MIN_AGE_MS) {
          val dot = upSlowX * upRefX[oldest] + upSlowY * upRefY[oldest] + upSlowZ * upRefZ[oldest]
          if (dot < HANDLING_TILT_COS) {
            triggerHandlingGateLocked(nowMs)
            upRefHead = 1; upRefCount = 1
            upRefTs[0] = nowMs; upRefX[0] = upSlowX; upRefY[0] = upSlowY; upRefZ[0] = upSlowZ
          }
        }
      }
    }

    val aVertical = ax * upUx + ay * upUy + az * upUz
    val aV = aVertical - GRAVITY_MPS2

    if (gap) resetBandpassLocked()

    // Broadband 0.8-12 Hz vertical dynamic impact (unconditionally stable 1st-order exponential)
    if (!impactFilterInit) {
      impactHpBaseline = aV
      impactLpState = 0.0
      impactFilterInit = true
    } else {
      val hpAlpha = 1.0 - exp(-TWO_PI * IMPACT_HP_HZ * dt)
      impactHpBaseline += hpAlpha * (aV - impactHpBaseline)
      val hpOut = aV - impactHpBaseline
      val safeLpHz = min(IMPACT_LP_HZ, 0.42 / dt)
      val lpAlpha = 1.0 - exp(-TWO_PI * safeLpHz * dt)
      impactLpState += lpAlpha * (hpOut - impactLpState)
    }
    pushImpactRmsLocked(impactLpState * impactLpState, eventMs)

    // Horizontal dynamic swing (gravity-removed, slow-mean-removed)
    val hx = ax - aVertical * upUx
    val hy = ay - aVertical * upUy
    val hz = az - aVertical * upUz
    if (!horizLpfInit || gap) {
      horizLpfX = hx; horizLpfY = hy; horizLpfZ = hz
      horizLpfInit = true
    } else {
      val ah = 1.0 - exp(-TWO_PI * ACCEL_UP_LPF_HZ * dt)
      horizLpfX += ah * (hx - horizLpfX)
      horizLpfY += ah * (hy - horizLpfY)
      horizLpfZ += ah * (hz - horizLpfZ)
    }
    val dx = hx - horizLpfX
    val dy = hy - horizLpfY
    val dz = hz - horizLpfZ
    val hDynG2 = (dx * dx + dy * dy + dz * dz) / (GRAVITY_MPS2 * GRAVITY_MPS2)
    pushHorizRmsLocked(hDynG2, eventMs)

    // Step cascade: 2nd-order Butterworth HP (1.25 Hz) + 4th-order Butterworth LP (4.3 Hz)
    if (abs(dt - bpCoefDt) > 0.0005) computeBandpassCoefsLocked(dt)
    val hpOutStep = hpB0 * aV + hpB1 * hpX1 + hpB2 * hpX2 - hpA1 * hpY1 - hpA2 * hpY2
    hpX2 = hpX1; hpX1 = aV; hpY2 = hpY1; hpY1 = hpOutStep
    val lp1Out = lp1B0 * hpOutStep + lp1B1 * lp1X1 + lp1B2 * lp1X2 - lp1A1 * lp1Y1 - lp1A2 * lp1Y2
    lp1X2 = lp1X1; lp1X1 = hpOutStep; lp1Y2 = lp1Y1; lp1Y1 = lp1Out
    val y = lp2B0 * lp1Out + lp2B1 * lp2X1 + lp2B2 * lp2X2 - lp2A1 * lp2Y1 - lp2A2 * lp2Y2
    lp2X2 = lp2X1; lp2X1 = lp1Out; lp2Y2 = lp2Y1; lp2Y1 = y

    if (!highBandInit) {
      highBandLpState = y
      highBandInit = true
    } else {
      val hbAlpha = 1.0 - exp(-TWO_PI * HIGH_BAND_HP_HZ * dt)
      highBandLpState += hbAlpha * (y - highBandLpState)
    }
    val hb = y - highBandLpState
    pushHighBandRmsLocked(hb * hb, eventMs)

    if (bpWarmup < BP_WARMUP_SAMPLES) {
      bpWarmup++
      pkPrev2 = pkPrev1
      pkPrev1 = y
      prevAccelEventMs = eventMs
      return
    }

    pushRmsLocked(y * y, eventMs)

    // Local maximum on the previous sample with zero-crossing re-arm + parabolic sub-sample interpolation
    if (y < 0.0) {
      pkArmed = true
    }
    val threshold = max(PEAK_MIN_THRESHOLD_MPS2, 0.5 * 1.41421356 * verticalRmsMps2)
    val curDtMs = if (prevAccelEventMs > 0L && eventMs > prevAccelEventMs) (eventMs - prevAccelEventMs).toDouble() else dt * 1000.0
    if (pkArmed && pkPrev1 > pkPrev2 && pkPrev1 >= y && pkPrev1 > threshold) {
      val denom = pkPrev2 - 2.0 * pkPrev1 + y
      val uniformSpacing = prevAccelDtMs > 0.0 && curDtMs > 0.0 && curDtMs >= prevAccelDtMs * 0.5 && curDtMs <= prevAccelDtMs * 2.0
      val offsetFrac = if (uniformSpacing && denom < -1e-9) ((0.5 * (pkPrev2 - y)) / denom).coerceIn(-0.5, 0.5) else 0.0
      val interpEventMs = if (prevAccelEventMs > 0L) (prevAccelEventMs + (offsetFrac * curDtMs)).toLong() else eventMs
      if (lastPeakEventMs == 0L || interpEventMs - lastPeakEventMs >= PEAK_REFRACTORY_MS) {
        pkArmed = false
        val interval = if (lastPeakEventMs > 0L) interpEventMs - lastPeakEventMs else 0L
        lastPeakEventMs = interpEventMs
        if (interval in 240L..1500L) {
          pushSymmetryIntervalLocked(interval.toDouble())
        }
        // 50 Hz 3D Butterworth accelerometer is the primary cadence source
        lastAccelStepElapsedMs = nowMs
        cadenceSource = "accelerometer_imu"
        val stepElapsedMs = resolveSensorEventElapsedMs(interpEventMs * 1_000_000L, nowMs)
        recordStepLocked(stepElapsedMs)
      }
    }
    pkPrev2 = pkPrev1
    pkPrev1 = y
    prevAccelEventMs = eventMs
    prevAccelDtMs = curDtMs
  }

  /** Rate-aware 2nd-order Butterworth HP (1.25 Hz) + 4th-order Butterworth LP (4.3 Hz). */
  private fun computeBandpassCoefsLocked(dt: Double) {
    val hpFc = min(STEP_HP_HZ, 0.42 / dt)
    val hpW0 = TWO_PI * hpFc * dt
    val hpCw = cos(hpW0)
    val hpAlpha = sin(hpW0) / (2.0 * BUTTER_Q2)
    val hpA0 = 1.0 + hpAlpha
    hpB0 = (1.0 + hpCw) * 0.5 / hpA0
    hpB1 = -(1.0 + hpCw) / hpA0
    hpB2 = hpB0
    hpA1 = (-2.0 * hpCw) / hpA0
    hpA2 = (1.0 - hpAlpha) / hpA0

    val lpFc = min(STEP_LP_HZ, 0.42 / dt)
    val lpW0 = TWO_PI * lpFc * dt
    val lpCw = cos(lpW0)
    val lpAlpha1 = sin(lpW0) / (2.0 * BUTTER_Q4_A)
    val lpA01 = 1.0 + lpAlpha1
    lp1B0 = (1.0 - lpCw) * 0.5 / lpA01
    lp1B1 = (1.0 - lpCw) / lpA01
    lp1B2 = lp1B0
    lp1A1 = (-2.0 * lpCw) / lpA01
    lp1A2 = (1.0 - lpAlpha1) / lpA01

    val lpAlpha2 = sin(lpW0) / (2.0 * BUTTER_Q4_B)
    val lpA02 = 1.0 + lpAlpha2
    lp2B0 = (1.0 - lpCw) * 0.5 / lpA02
    lp2B1 = (1.0 - lpCw) / lpA02
    lp2B2 = lp2B0
    lp2A1 = (-2.0 * lpCw) / lpA02
    lp2A2 = (1.0 - lpAlpha2) / lpA02

    bpCoefDt = dt
  }

  private fun pushImpactRmsLocked(sq: Double, eventMs: Long) {
    if (impactCount == RMS_RING_CAPACITY) {
      val oldest = (impactHead - impactCount + RMS_RING_CAPACITY) % RMS_RING_CAPACITY
      impactSum -= impactSq[oldest]; impactCount--
    }
    impactSq[impactHead] = sq; impactTs[impactHead] = eventMs
    impactHead = (impactHead + 1) % RMS_RING_CAPACITY; impactCount++; impactSum += sq
    val cutoff = eventMs - RMS_WINDOW_MS
    while (impactCount > 1) {
      val oldest = (impactHead - impactCount + RMS_RING_CAPACITY) % RMS_RING_CAPACITY
      if (impactTs[oldest] >= cutoff) break
      impactSum -= impactSq[oldest]; impactCount--
    }
    if (impactSum < 0.0) impactSum = 0.0
    impactRmsMps2 = if (impactCount > 0) sqrt(impactSum / impactCount) else 0.0
  }

  private fun pushHighBandRmsLocked(sq: Double, eventMs: Long) {
    if (highBandCount == RMS_RING_CAPACITY) {
      val oldest = (highBandHead - highBandCount + RMS_RING_CAPACITY) % RMS_RING_CAPACITY
      highBandSum -= highBandSq[oldest]; highBandCount--
    }
    highBandSq[highBandHead] = sq; highBandTs[highBandHead] = eventMs
    highBandHead = (highBandHead + 1) % RMS_RING_CAPACITY; highBandCount++; highBandSum += sq
    val cutoff = eventMs - RMS_WINDOW_MS
    while (highBandCount > 1) {
      val oldest = (highBandHead - highBandCount + RMS_RING_CAPACITY) % RMS_RING_CAPACITY
      if (highBandTs[oldest] >= cutoff) break
      highBandSum -= highBandSq[oldest]; highBandCount--
    }
    if (highBandSum < 0.0) highBandSum = 0.0
    highBandRmsMps2 = if (highBandCount > 0) sqrt(highBandSum / highBandCount) else 0.0
  }

  private fun pushHorizRmsLocked(sq: Double, eventMs: Long) {
    if (horizCount == RMS_RING_CAPACITY) {
      val oldest = (horizHead - horizCount + RMS_RING_CAPACITY) % RMS_RING_CAPACITY
      horizSum -= horizSq[oldest]; horizCount--
    }
    horizSq[horizHead] = sq; horizTs[horizHead] = eventMs
    horizHead = (horizHead + 1) % RMS_RING_CAPACITY; horizCount++; horizSum += sq
    val cutoff = eventMs - RMS_WINDOW_MS
    while (horizCount > 1) {
      val oldest = (horizHead - horizCount + RMS_RING_CAPACITY) % RMS_RING_CAPACITY
      if (horizTs[oldest] >= cutoff) break
      horizSum -= horizSq[oldest]; horizCount--
    }
    if (horizSum < 0.0) horizSum = 0.0
    horizRmsG = if (horizCount > 0) sqrt(horizSum / horizCount) else 0.0
  }

  private fun pushGyroMagRmsLocked(sq: Double, eventMs: Long) {
    if (gyroMagCount == RMS_RING_CAPACITY) {
      val oldest = (gyroMagHead - gyroMagCount + RMS_RING_CAPACITY) % RMS_RING_CAPACITY
      gyroMagSum -= gyroMagSq[oldest]; gyroMagCount--
    }
    gyroMagSq[gyroMagHead] = sq; gyroMagTs[gyroMagHead] = eventMs
    gyroMagHead = (gyroMagHead + 1) % RMS_RING_CAPACITY; gyroMagCount++; gyroMagSum += sq
    val cutoff = eventMs - RMS_WINDOW_MS
    while (gyroMagCount > 1) {
      val oldest = (gyroMagHead - gyroMagCount + RMS_RING_CAPACITY) % RMS_RING_CAPACITY
      if (gyroMagTs[oldest] >= cutoff) break
      gyroMagSum -= gyroMagSq[oldest]; gyroMagCount--
    }
    if (gyroMagSum < 0.0) gyroMagSum = 0.0
    gyroMagRms = if (gyroMagCount > 0) sqrt(gyroMagSum / gyroMagCount) else 0.0
  }

  private fun pushRmsLocked(sq: Double, eventMs: Long) {
    if (rmsCount == RMS_RING_CAPACITY) {
      val oldest = (rmsHead - rmsCount + RMS_RING_CAPACITY) % RMS_RING_CAPACITY
      rmsSum -= rmsSq[oldest]
      rmsCount--
    }
    rmsSq[rmsHead] = sq
    rmsTs[rmsHead] = eventMs
    rmsHead = (rmsHead + 1) % RMS_RING_CAPACITY
    rmsCount++
    rmsSum += sq
    val cutoff = eventMs - RMS_WINDOW_MS
    while (rmsCount > 1) {
      val oldest = (rmsHead - rmsCount + RMS_RING_CAPACITY) % RMS_RING_CAPACITY
      if (rmsTs[oldest] >= cutoff) break
      rmsSum -= rmsSq[oldest]
      rmsCount--
    }
    if (rmsSum < 0.0) rmsSum = 0.0
    verticalRmsMps2 = if (rmsCount > 0) sqrt(rmsSum / rmsCount) else 0.0
  }

  private fun pushSymmetryIntervalLocked(intervalMs: Double) {
    symIntervals[symPushCount % SYMMETRY_RING_CAPACITY] = intervalMs
    symPushCount++
    if (symPushCount < SYMMETRY_RING_CAPACITY) return
    var even = 0.0
    var odd = 0.0
    for (i in 0 until SYMMETRY_RING_CAPACITY) {
      if (i % 2 == 0) even += symIntervals[i] else odd += symIntervals[i]
    }
    val hi = max(even, odd)
    if (hi <= 0.0) return
    val ratio = min(even, odd) / hi
    // Waistband/pelvis sees both footstrikes evenly; arm/hand carry alternates long/short intervals.
    if (ratio >= 0.88) {
      carryModeHint = CARRY_PELVIS
    } else if (ratio < 0.75) {
      carryModeHint = CARRY_ARM
    }
  }

  private fun onGyroLocked(gx: Double, gy: Double, gz: Double, tsNs: Long, nowMs: Long) {
    val last = gyroLastTsNs
    gyroLastTsNs = tsNs
    gyroLastElapsedMs = nowMs
    if (last == 0L || tsNs <= last || tsNs - last > GAP_RESET_NS) return
    var dt = (tsNs - last) / 1e9
    if (dt > MAX_DT_S) dt = MAX_DT_S
    resolveUpLocked(nowMs)
    if (upSource == UP_SRC_NONE) {
      gyroUpQuality = 0.0
      return
    }
    val gMagSq = gx * gx + gy * gy + gz * gz
    pushGyroMagRmsLocked(gMagSq, tsNs / 1_000_000L)
    val omegaYaw = gx * upUx + gy * upUy + gz * upUz
    // Non-yaw perpendicular angular velocity check for handling transient (outside arm/armband carry)
    val px = gx - omegaYaw * upUx
    val py = gy - omegaYaw * upUy
    val pz = gz - omegaYaw * upUz
    val omegaPerp = sqrt(px * px + py * py + pz * pz)
    val effCarry = effectiveCarryModeLocked()
    if (effCarry != CARRY_ARM && carryModePreference != PREF_ARMBAND && omegaPerp > HANDLING_PERP_GYRO_RAD_S) {
      highPerpGyroMs += min(dt * 1000.0, 100.0)
      if (highPerpGyroMs >= HANDLING_PERP_GYRO_MS) {
        triggerHandlingGateLocked(nowMs)
        highPerpGyroMs = 0.0
      }
    } else {
      highPerpGyroMs = max(0.0, highPerpGyroMs - dt * 500.0)
    }

    if (isHandlingActiveLocked(nowMs)) {
      clearYawLocked()
      return
    }
    gyroUpQuality = if (upSource == UP_SRC_ACCEL_LPF) 0.6 else 1.0
    // CCW ENU yaw rate: positive = counter-clockwise viewed from above
    val alpha = 1.0 - exp(-TWO_PI * YAW_LPF_HZ * dt)
    yawRateRadPerSec += alpha * (omegaYaw - yawRateRadPerSec)
    val dTheta = yawRateRadPerSec * dt
    windowDeltaHeadingRad += dTheta
    fixDeltaHeadingRad += dTheta
    windowGyroCoveredS += dt
  }

  private fun onPressureLocked(pHpa: Double, tsNs: Long, nowMs: Long) {
    if (pHpa.isNaN() || pHpa < 300.0 || pHpa > 1100.0) return
    if (!baroInit) {
      baroP0 = pHpa
      baroLpf = pHpa
      baroInit = true
    } else {
      var dt = if (baroLastTsNs > 0L && tsNs > baroLastTsNs) (tsNs - baroLastTsNs) / 1e9 else 0.1
      if (dt < 0.02) dt = 0.02
      if (dt > 5.0) dt = 5.0
      val alpha = 1.0 - exp(-TWO_PI * BARO_LPF_HZ * dt)
      baroLpf += alpha * (pHpa - baroLpf)
    }
    baroLastTsNs = tsNs
    baroLastElapsedMs = nowMs
    baroRelativeAltM = 44330.0 * (1.0 - (baroLpf / baroP0).pow(0.190295))
  }

  private fun currentBaroAltLocked(nowMs: Long): Double? {
    if (!baroInit || baroLastElapsedMs == 0L || nowMs - baroLastElapsedMs > BARO_STALE_MS) return null
    return (baroRelativeAltM * 100.0).roundToInt() / 100.0
  }

  private fun computeGyroConfidenceLocked(nowMs: Long): Double {
    if (!gyroRegistered || gyroLastElapsedMs == 0L || nowMs - gyroLastElapsedMs > GYRO_STALE_MS) return 0.0
    val coverage = min(1.0, windowGyroCoveredS / 0.9)
    return (gyroUpQuality * coverage).coerceIn(0.0, 1.0)
  }

  // ---- 1 Hz monotonic fusion scheduler ----

  private fun startSchedulerLocked(handler: Handler) {
    val myGen = generation
    val runnable = object : Runnable {
      override fun run() {
        val frame = emitFrame(myGen) ?: return
        nextTickUptimeMs += FRAME_INTERVAL_MS
        val nowUp = SystemClock.uptimeMillis()
        if (nextTickUptimeMs <= nowUp) {
          nextTickUptimeMs = nowUp + FRAME_INTERVAL_MS
        }
        handler.postAtTime(this, nextTickUptimeMs)
        try {
          onNativeFusionFrame?.invoke(frame)
        } catch (_: Throwable) {
        }
      }
    }
    tickRunnable = runnable
    nextTickUptimeMs = SystemClock.uptimeMillis() + FRAME_INTERVAL_MS
    handler.postAtTime(runnable, nextTickUptimeMs)
  }

  private fun emitFrame(myGen: Int): Map<String, Any?>? {
    synchronized(lock) {
      if (!started || myGen != generation) return null
      val nowMs = SystemClock.elapsedRealtime()
      if (lastFrameMonoMs > 0L) {
        val gap = nowMs - lastFrameMonoMs
        if (gap > 1500L) {
          droppedFrameCount += ((gap + 500L) / 1000L) - 1L
        }
      }
      lastFrameMonoMs = nowMs
      sequenceNumber++
      computeCadenceStateLocked(nowMs)

      val hasFix = nativeFixElapsedMs > 0L
      val gnssAge = if (hasFix) nowMs - nativeFixElapsedMs else -1L
      val hasFreshGnss = hasFix && gnssAge in 0L..FRESH_GNSS_MS
      val gnssStatusFresh = lastGnssStatusElapsedMs > 0L && (nowMs - lastGnssStatusElapsedMs) <= 8000L

      val frame: Map<String, Any?> = mapOf(
        "sessionId" to sessionId,
        "sequenceNumber" to sequenceNumber.toDouble(),
        "monotonicMs" to nowMs.toDouble(),
        "wallTimeMs" to System.currentTimeMillis().toDouble(),
        "hasFreshGnss" to hasFreshGnss,
        "gnssAgeMs" to if (hasFix) gnssAge.toDouble() else null,
        "lat" to nativeLat,
        "lon" to nativeLon,
        "elevationM" to nativeAltitudeM,
        "accuracyM" to nativeAccuracyM,
        "speedMps" to nativeSpeedMps,
        "speedAccuracyMps" to nativeSpeedAccuracyMps,
        "headingDeg" to nativeBearingDeg,
        "deltaHeadingRad" to if (isHandlingActiveLocked(nowMs)) 0.0 else windowDeltaHeadingRad,
        "yawRateRadPerSec" to if (isHandlingActiveLocked(nowMs)) 0.0 else yawRateRadPerSec,
        "gyroConfidence" to if (isHandlingActiveLocked(nowMs)) 0.0 else computeGyroConfidenceLocked(nowMs),
        "cadenceSpm" to round1(outCadenceSpm),
        "isStepping" to outIsStepping,
        "sessionSteps" to sessionSteps,
        "verticalOscillationRmsG" to impactRmsMps2 / GRAVITY_MPS2,
        "verticalImpactRmsG" to impactRmsMps2 / GRAVITY_MPS2,
        "carryModeHint" to effectiveCarryModeLocked(),
        "isHandlingTransient" to isHandlingActiveLocked(nowMs),
        "top4AvgCn0DbHz" to if (gnssStatusFresh && top4Valid) round1(top4AvgCn0DbHz) else null,
        "l5UsedCount" to if (gnssStatusFresh) l5UsedCount else 0,
        "satellitesUsed" to if (gnssStatusFresh) satellitesUsed else 0,
        "hasDualBandL5" to (gnssStatusFresh && hasDualBandL5),
        "baroRelativeAltM" to currentBaroAltLocked(nowMs),
        "droppedFrameCount" to droppedFrameCount.toDouble(),
      )
      // Atomic window reset: each angle increment lands in exactly one frame
      windowDeltaHeadingRad = 0.0
      windowGyroCoveredS = 0.0

      frameRing[frameHead] = frame
      frameSeqs[frameHead] = sequenceNumber
      frameHead = (frameHead + 1) % FRAME_RING_CAPACITY
      if (frameCount < FRAME_RING_CAPACITY) frameCount++
      return frame
    }
  }

  @SuppressLint("MissingPermission")
  private fun startGnssLocked() {
    if (!hasFineLocationPermission()) return
    val lm = appContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return
    locationManager = lm
    val myGen = generation

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      val cb = object : GnssStatus.Callback() {
        override fun onSatelliteStatusChanged(status: GnssStatus) {
          val total = status.satelliteCount
          var uniqueCount = 0

          // Deduplicate used-in-fix signals per unique satellite (constellation, svid): L1+L5 on the
          // same SV counts once, keeping the max CN0 and OR-ing the L5 flag.
          for (i in 0 until total) {
            if (!status.usedInFix(i)) continue
            val key = (status.getConstellationType(i) shl 16) or (status.getSvid(i) and 0xFFFF)
            val cn0 = status.getCn0DbHz(i)
            var isL5 = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && status.hasCarrierFrequencyHz(i)) {
              val freqHz = status.getCarrierFrequencyHz(i)
              // L5 / E5a / B2a dual-frequency band (~1176.45 MHz)
              isL5 = freqHz in 1_150_000_000f..1_230_000_000f
            }
            var j = 0
            while (j < uniqueCount && gnssKeys[j] != key) j++
            if (j == uniqueCount) {
              if (uniqueCount >= MAX_GNSS_SLOTS) continue
              gnssKeys[j] = key
              gnssCn0[j] = cn0
              gnssL5[j] = isL5
              uniqueCount++
            } else {
              if (cn0 > gnssCn0[j]) gnssCn0[j] = cn0
              if (isL5) gnssL5[j] = true
            }
          }

          var positive = 0
          var cn0Sum = 0.0
          var l5Count = 0
          for (j in 0 until uniqueCount) {
            if (gnssL5[j]) l5Count++
            val c = gnssCn0[j]
            if (c > 0f) {
              gnssSortScratch[positive++] = c
              cn0Sum += c.toDouble()
            }
          }
          var top4 = 0.0
          if (positive > 0) {
            Arrays.sort(gnssSortScratch, 0, positive)
            val take = min(4, positive)
            var s = 0.0
            for (k in 0 until take) s += gnssSortScratch[positive - 1 - k].toDouble()
            top4 = s / take
          }

          synchronized(lock) {
            if (!started || myGen != generation) return
            satellitesInView = total
            satellitesUsed = uniqueCount
            avgCn0DbHz = if (positive > 0) cn0Sum / positive else 0.0
            hasDualBandL5 = l5Count > 0
            l5UsedCount = l5Count
            top4Valid = positive > 0
            top4AvgCn0DbHz = top4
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
          if (!started || myGen != generation) return@synchronized null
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
          // Monotonic fix time from the GNSS chipset clock; guard against bogus OEM values
          val fixMono = loc.elapsedRealtimeNanos / 1_000_000L
          nativeFixElapsedMs = if (fixMono in 1L..nowElapsed) fixMono else nowElapsed

          val fixDelta = fixDeltaHeadingRad
          fixDeltaHeadingRad = 0.0
          val gnssStatusFresh = lastGnssStatusElapsedMs > 0L && (nowElapsed - lastGnssStatusElapsedMs) <= 8000L

          mapOf(
            "timestampMs" to loc.time.toDouble(),
            "lat" to loc.latitude,
            "lon" to loc.longitude,
            "elevationM" to (if (loc.hasAltitude()) loc.altitude else null),
            "accuracyM" to (if (loc.hasAccuracy()) loc.accuracy.toDouble() else 12.0),
            "speedMps" to nativeSpeedMps,
            "speedAccuracyMps" to nativeSpeedAccuracyMps,
            "headingDeg" to nativeBearingDeg,
            // Optional fusion extensions
            "monotonicMs" to nativeFixElapsedMs.toDouble(),
            "deltaHeadingRad" to if (isHandlingActiveLocked(nowElapsed)) 0.0 else fixDelta,
            "yawRateRadPerSec" to if (isHandlingActiveLocked(nowElapsed)) 0.0 else yawRateRadPerSec,
            "gyroConfidence" to if (isHandlingActiveLocked(nowElapsed)) 0.0 else computeGyroConfidenceLocked(nowElapsed),
            "verticalOscillationRmsG" to impactRmsMps2 / GRAVITY_MPS2,
            "verticalImpactRmsG" to impactRmsMps2 / GRAVITY_MPS2,
            "carryModeHint" to effectiveCarryModeLocked(),
            "isHandlingTransient" to isHandlingActiveLocked(nowElapsed),
            "top4AvgCn0DbHz" to if (gnssStatusFresh && top4Valid) round1(top4AvgCn0DbHz) else null,
            "l5UsedCount" to if (gnssStatusFresh) l5UsedCount else 0,
            "baroRelativeAltM" to currentBaroAltLocked(nowElapsed),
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
    fusionListener?.let { l ->
      try {
        sm?.unregisterListener(l)
      } catch (_: Throwable) {
      }
    }
    stepListener = null
    fusionListener = null

    val handler = imuHandler
    val runnable = tickRunnable
    if (handler != null && runnable != null) {
      handler.removeCallbacks(runnable)
    }
    tickRunnable = null
    imuHandler = null
    val thread = imuThread
    imuThread = null
    try {
      thread?.quitSafely()
    } catch (_: Throwable) {
    }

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

  // ---- Step ring / cadence ----

  private fun stepAt(i: Int): Long {
    return stepRing[(stepHead - stepCount + i + STEP_RING_CAPACITY) % STEP_RING_CAPACITY]
  }

  private fun resolveSensorEventElapsedMs(eventTimestampNs: Long, nowElapsedMs: Long): Long {
    val monoMs = eventTimestampNs / 1_000_000L
    return if (monoMs in (nowElapsedMs - 15_000L)..(nowElapsedMs + 250L)) {
      min(monoMs, nowElapsedMs)
    } else {
      nowElapsedMs
    }
  }

  private fun recordStepLocked(stepElapsedMs: Long) {
    if (lastStepElapsedMs > 0L && stepElapsedMs - lastStepElapsedMs < 220L) {
      return
    }
    lastStepElapsedMs = stepElapsedMs
    sessionSteps++
    stepRing[stepHead] = stepElapsedMs
    stepHead = (stepHead + 1) % STEP_RING_CAPACITY
    if (stepCount < STEP_RING_CAPACITY) stepCount++
    pruneStepsLocked(stepElapsedMs)
  }

  private fun pruneStepsLocked(nowElapsedMs: Long) {
    val cutoff = nowElapsedMs - 12_000L
    while (stepCount > 0 && stepAt(0) < cutoff) {
      stepCount--
    }
  }

  /** Writes outIsStepping / outCadenceSpm without allocating. */
  private fun computeCadenceStateLocked(nowElapsed: Long) {
    pruneStepsLocked(nowElapsed)
    val msSinceLastStep = if (lastStepElapsedMs > 0L) nowElapsed - lastStepElapsedMs else Long.MAX_VALUE
    var recentStepCount = 0
    for (i in 0 until stepCount) {
      if (nowElapsed - stepAt(i) <= 4500L) recentStepCount++
    }
    outIsStepping = msSinceLastStep <= 3200L && recentStepCount >= 2
    if (!outIsStepping) {
      outCadenceSpm = 0.0
      return
    }
    var rawCadence = computeMedianCadenceLocked(nowElapsed)
    // Single-arm natural swing half-cadence doubling guard (explicitly parenthesized)
    val effCarry = effectiveCarryModeLocked()
    val isArmCarry = effCarry == CARRY_ARM
    val isArmSwing = isArmCarry && (horizRmsG >= 0.45 || gyroMagRms >= 2.0)
    val impactG = impactRmsMps2 / GRAVITY_MPS2
    val highBandG = highBandRmsMps2 / GRAVITY_MPS2
    val stepBandG = verticalRmsMps2 / GRAVITY_MPS2
    val hasHarmonicOrImpact =
      impactG >= 0.25 || (highBandG >= 0.22 && highBandG / max(0.1, stepBandG) >= 0.28)
    if (rawCadence in 70.0..102.0 && isArmSwing && hasHarmonicOrImpact) {
      rawCadence = (rawCadence * 2.0).coerceIn(140.0, 216.0)
    }
    outCadenceSpm = rawCadence
  }

  private fun computeMedianCadenceLocked(nowElapsedMs: Long): Double {
    val windowCutoff = nowElapsedMs - 8000L
    var n = 0
    var prev = -1L
    var recentCount = 0
    for (i in 0 until stepCount) {
      val t = stepAt(i)
      if (t < windowCutoff || t < lastCarryInvalidatedElapsedMs) continue
      recentCount++
      if (prev >= 0L) {
        val dt = t - prev
        if (dt in 240L..1200L) {
          cadenceScratch[n++] = dt
        }
      }
      prev = t
    }
    if (recentCount < 3 || n < 2) return 0.0
    Arrays.sort(cadenceScratch, 0, n)
    val mid = n / 2
    val medianMs = if (n % 2 == 1) {
      cadenceScratch[mid].toDouble()
    } else {
      (cadenceScratch[mid - 1] + cadenceScratch[mid]) / 2.0
    }
    if (medianMs <= 0.0) return 0.0
    return (60_000.0 / medianMs).coerceIn(60.0, 230.0)
  }

  private fun round1(v: Double): Double {
    if (v.isNaN() || v.isInfinite()) return 0.0
    return (v * 10.0).roundToInt() / 10.0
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
