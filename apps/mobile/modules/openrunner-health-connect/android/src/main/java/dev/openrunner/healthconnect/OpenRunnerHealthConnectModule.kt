package dev.openrunner.healthconnect

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.RemoteException
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.annotation.RequiresApi
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseRouteResult
import androidx.health.connect.client.records.ExerciseSegment
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SpeedRecord
import androidx.health.connect.client.records.StepsCadenceRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.temporal.ChronoUnit
import java.util.TreeMap
import java.util.TreeSet
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class OpenRunnerHealthConnectModule : Module() {
  private val permissionRequestMutex = Mutex()
  private val pendingPermissionDeferred = AtomicReference<CompletableDeferred<Set<String>>?>(null)

  override fun definition() = ModuleDefinition {
    Name("OpenRunnerHealthConnect")

    OnDestroy {
      pendingPermissionDeferred.getAndSet(null)?.let { deferred ->
        if (!deferred.isCompleted) {
          deferred.complete(emptySet())
        }
      }
    }

    AsyncFunction("getAvailabilityAsync") Coroutine { ->
      val context = appContext.reactContext ?: return@Coroutine unavailableMap()
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        return@Coroutine unavailableMap()
      }
      HealthConnectApi26Impl.getAvailability(context)
    }

    AsyncFunction("getGrantedPermissionsAsync") Coroutine { ->
      val context = appContext.reactContext ?: return@Coroutine emptyPermissionsMap()
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        return@Coroutine emptyPermissionsMap()
      }
      HealthConnectApi26Impl.getGrantedPermissions(context)
    }

    AsyncFunction("requestPermissionsAsync") Coroutine { ->
      val context = appContext.reactContext ?: return@Coroutine emptyPermissionsMap()
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        return@Coroutine emptyPermissionsMap()
      }
      permissionRequestMutex.withLock {
        val activity = appContext.currentActivity as? ComponentActivity
        HealthConnectApi26Impl.requestPermissions(
          context = context,
          activity = activity,
          pendingDeferredRef = pendingPermissionDeferred,
        )
      }
    }

    AsyncFunction("openHealthConnectSettingsAsync") Coroutine { ->
      val context = appContext.reactContext ?: return@Coroutine false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        return@Coroutine false
      }
      HealthConnectApi26Impl.openHealthConnectSettings(context)
    }

    AsyncFunction("readHeartRateAndCadenceAsync") Coroutine { startIso: String, endIso: String ->
      val context = appContext.reactContext ?: return@Coroutine emptyHrCadenceMap()
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        return@Coroutine emptyHrCadenceMap()
      }
      HealthConnectApi26Impl.readHeartRateAndCadence(context, startIso, endIso)
    }

    AsyncFunction("readRunningSessionsAsync") Coroutine { days: Int ->
      val context = appContext.reactContext ?: return@Coroutine emptyList<Map<String, Any?>>()
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        return@Coroutine emptyList<Map<String, Any?>>()
      }
      HealthConnectApi26Impl.readRunningSessions(context, days)
    }
  }

  private fun unavailableMap(): Map<String, Any> = mapOf(
    "available" to false,
    "status" to "unavailable",
    "sdkStatus" to 1,
  )

  private fun emptyPermissionsMap(): Map<String, Any> = mapOf(
    "allGranted" to false,
    "granted" to emptyList<String>(),
    "missing" to FALLBACK_REQUIRED_PERMISSIONS,
  )

  private fun emptyHrCadenceMap(): Map<String, Any> = mapOf(
    "hrSamples" to emptyList<Map<String, Any>>(),
    "cadenceSamples" to emptyList<Map<String, Any>>(),
    "sourcePackages" to emptyList<String>(),
  )

  companion object {
    private val FALLBACK_REQUIRED_PERMISSIONS = listOf(
      "android.permission.health.READ_HEART_RATE",
      "android.permission.health.READ_EXERCISE",
      "android.permission.health.READ_DISTANCE",
      "android.permission.health.READ_STEPS",
      "android.permission.health.READ_SPEED",
      "android.permission.health.READ_RESTING_HEART_RATE",
    )
  }
}

@RequiresApi(Build.VERSION_CODES.O)
internal object HealthConnectApi26Impl {
  private const val PROVIDER_PACKAGE_NAME = "com.google.android.apps.healthdata"
  private const val MAX_PAGES = 50
  private const val PAGE_SIZE = 1000
  private const val MAX_SESSIONS = 100

  private val requestCounter = AtomicInteger(0)

  private val READ_HEART_RATE = HealthPermission.getReadPermission(HeartRateRecord::class)
  private val READ_EXERCISE = HealthPermission.getReadPermission(ExerciseSessionRecord::class)
  private val READ_DISTANCE = HealthPermission.getReadPermission(DistanceRecord::class)
  private val READ_STEPS = HealthPermission.getReadPermission(StepsRecord::class)
  private val READ_SPEED = HealthPermission.getReadPermission(SpeedRecord::class)
  private val READ_RESTING_HEART_RATE = HealthPermission.getReadPermission(RestingHeartRateRecord::class)

  private val REQUIRED_PERMISSIONS: List<String> = listOf(
    READ_HEART_RATE,
    READ_EXERCISE,
    READ_DISTANCE,
    READ_STEPS,
    READ_SPEED,
    READ_RESTING_HEART_RATE,
  )

  private val RUNNING_EXERCISE_TYPES: Set<Int> = setOf(
    ExerciseSessionRecord.EXERCISE_TYPE_RUNNING,
    ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL,
  )

  private data class HrCadenceInternal(
    val hrSamples: List<Pair<Long, Int>>,
    val cadenceSamples: List<Pair<Long, Double>>,
    val sourcePackages: List<String>,
  )

  fun getAvailability(context: Context): Map<String, Any> {
    val sdkStatus = try {
      HealthConnectClient.getSdkStatus(context, PROVIDER_PACKAGE_NAME)
    } catch (_: Throwable) {
      try {
        HealthConnectClient.getSdkStatus(context)
      } catch (_: Throwable) {
        HealthConnectClient.SDK_UNAVAILABLE
      }
    }

    val (available, status) = when (sdkStatus) {
      HealthConnectClient.SDK_AVAILABLE -> true to "available"
      HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED ->
        false to "provider_update_required"
      else -> false to "unavailable"
    }

    return mapOf(
      "available" to available,
      "status" to status,
      "sdkStatus" to sdkStatus,
    )
  }

  private fun getClientOrNull(context: Context): HealthConnectClient? {
    val status = try {
      HealthConnectClient.getSdkStatus(context, PROVIDER_PACKAGE_NAME)
    } catch (_: Throwable) {
      try {
        HealthConnectClient.getSdkStatus(context)
      } catch (_: Throwable) {
        HealthConnectClient.SDK_UNAVAILABLE
      }
    }
    if (status != HealthConnectClient.SDK_AVAILABLE) return null
    return try {
      HealthConnectClient.getOrCreate(context)
    } catch (_: Throwable) {
      null
    }
  }

  private fun buildPermissionsMap(grantedSet: Set<String>): Map<String, Any> {
    val grantedSorted = grantedSet.sorted()
    val missing = REQUIRED_PERMISSIONS.filter { !grantedSet.contains(it) }
    return mapOf(
      "allGranted" to missing.isEmpty(),
      "granted" to grantedSorted,
      "missing" to missing,
    )
  }

  private suspend fun fetchGrantedPermissionsSet(client: HealthConnectClient): Set<String> {
    return try {
      client.permissionController.getGrantedPermissions()
    } catch (_: SecurityException) {
      emptySet()
    } catch (_: RemoteException) {
      emptySet()
    } catch (_: Throwable) {
      emptySet()
    }
  }

  suspend fun getGrantedPermissions(context: Context): Map<String, Any> {
    val client = getClientOrNull(context) ?: return buildPermissionsMap(emptySet())
    val granted = fetchGrantedPermissionsSet(client)
    return buildPermissionsMap(granted)
  }

  suspend fun requestPermissions(
    context: Context,
    activity: ComponentActivity?,
    pendingDeferredRef: AtomicReference<CompletableDeferred<Set<String>>?>,
  ): Map<String, Any> {
    val client = getClientOrNull(context) ?: return buildPermissionsMap(emptySet())
    val alreadyGranted = fetchGrantedPermissionsSet(client)
    val missingBefore = REQUIRED_PERMISSIONS.filter { !alreadyGranted.contains(it) }
    if (missingBefore.isEmpty()) {
      return buildPermissionsMap(alreadyGranted)
    }

    if (activity == null || activity.isFinishing || activity.isDestroyed) {
      return buildPermissionsMap(alreadyGranted)
    }

    val deferred = CompletableDeferred<Set<String>>()
    pendingDeferredRef.set(deferred)

    val contract = PermissionController.createRequestPermissionResultContract()
    val registryKey = "openrunner_hc_permissions_${requestCounter.incrementAndGet()}"
    val launcherRef = AtomicReference<ActivityResultLauncher<Set<String>>?>(null)
    val permissionsToRequest = REQUIRED_PERMISSIONS.toSet()

    try {
      activity.runOnUiThread {
        try {
          if (activity.isFinishing || activity.isDestroyed) {
            deferred.complete(emptySet())
            return@runOnUiThread
          }
          val launcher = activity.activityResultRegistry.register(registryKey, contract) { result ->
            try {
              launcherRef.getAndSet(null)?.unregister()
            } catch (_: Throwable) {
              // Ignore unregister errors
            }
            if (!deferred.isCompleted) {
              deferred.complete(result ?: emptySet())
            }
          }
          launcherRef.set(launcher)
          launcher.launch(permissionsToRequest)
        } catch (_: Throwable) {
          try {
            launcherRef.getAndSet(null)?.unregister()
          } catch (_: Throwable) {
            // Ignore unregister errors
          }
          if (!deferred.isCompleted) {
            deferred.complete(emptySet())
          }
        }
      }

      val callbackGranted = deferred.await()
      val refreshedGranted = fetchGrantedPermissionsSet(client)
      val effectiveGranted = if (refreshedGranted.isNotEmpty()) {
        refreshedGranted
      } else {
        alreadyGranted + callbackGranted
      }
      return buildPermissionsMap(effectiveGranted)
    } catch (_: Throwable) {
      return buildPermissionsMap(fetchGrantedPermissionsSet(client).ifEmpty { alreadyGranted })
    } finally {
      pendingDeferredRef.compareAndSet(deferred, null)
      val remainingLauncher = launcherRef.getAndSet(null)
      if (remainingLauncher != null) {
        try {
          activity.runOnUiThread {
            try {
              remainingLauncher.unregister()
            } catch (_: Throwable) {
              // Ignore
            }
          }
        } catch (_: Throwable) {
          // Ignore
        }
      }
    }
  }

  fun openHealthConnectSettings(context: Context): Boolean {
    val sdkStatus = try {
      HealthConnectClient.getSdkStatus(context, PROVIDER_PACKAGE_NAME)
    } catch (_: Throwable) {
      HealthConnectClient.SDK_UNAVAILABLE
    }

    val candidates = mutableListOf<Intent>()

    if (sdkStatus == HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED) {
      candidates.add(
        Intent(Intent.ACTION_VIEW).apply {
          setPackage("com.android.vending")
          data = Uri.parse(
            "market://details?id=$PROVIDER_PACKAGE_NAME&url=healthconnect%3A%2F%2Fonboarding",
          )
          putExtra("overlay", true)
          putExtra("callerId", context.packageName)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
    }

    candidates.add(
      Intent(HealthConnectClient.ACTION_HEALTH_CONNECT_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      },
    )

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      candidates.add(
        Intent("android.health.connect.action.HEALTH_HOME_SETTINGS").apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
    }

    candidates.add(
      Intent("androidx.health.ACTION_HEALTH_CONNECT_SETTINGS").apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      },
    )

    for (intent in candidates) {
      try {
        context.startActivity(intent)
        return true
      } catch (_: Throwable) {
        // Try next candidate intent
      }
    }
    return false
  }

  suspend fun readHeartRateAndCadence(
    context: Context,
    startIso: String,
    endIso: String,
  ): Map<String, Any> {
    val start = parseIsoInstant(startIso) ?: return emptyHrCadenceMap()
    val end = parseIsoInstant(endIso) ?: return emptyHrCadenceMap()
    if (!end.isAfter(start)) return emptyHrCadenceMap()

    val client = getClientOrNull(context) ?: return emptyHrCadenceMap()
    val granted = fetchGrantedPermissionsSet(client)
    val result = readHrAndCadenceInternal(
      client = client,
      granted = granted,
      start = start,
      end = end,
      preferredPackage = null,
    )

    return mapOf(
      "hrSamples" to result.hrSamples.map { (ts, bpm) ->
        mapOf("timestampMs" to ts, "hrBpm" to bpm)
      },
      "cadenceSamples" to result.cadenceSamples.map { (ts, spm) ->
        mapOf("timestampMs" to ts, "cadenceSpm" to spm)
      },
      "sourcePackages" to result.sourcePackages,
    )
  }

  suspend fun readRunningSessions(
    context: Context,
    days: Int,
  ): List<Map<String, Any?>> {
    val client = getClientOrNull(context) ?: return emptyList()
    val granted = fetchGrantedPermissionsSet(client)
    if (!granted.contains(READ_EXERCISE)) {
      return emptyList()
    }

    val safeDays = days.coerceIn(1, 365)
    val end = Instant.now()
    val start = end.minus(safeDays.toLong(), ChronoUnit.DAYS)

    val allSessions = readRecordsPaginated(
      client = client,
      recordType = ExerciseSessionRecord::class,
      timeRangeFilter = TimeRangeFilter.between(start, end),
    )

    val runningSessions = allSessions
      .filter { it.exerciseType in RUNNING_EXERCISE_TYPES && it.endTime.isAfter(it.startTime) }
      .sortedByDescending { it.startTime }
      .take(MAX_SESSIONS)

    val output = ArrayList<Map<String, Any?>>(runningSessions.size)
    for (session in runningSessions) {
      try {
        output.add(buildRunningSessionMap(client, granted, session))
      } catch (_: SecurityException) {
        // Skip session if permission was revoked mid-read
      } catch (_: RemoteException) {
        // Skip session on transient IPC failure
      } catch (_: Throwable) {
        // Skip malformed session without failing entire batch
      }
    }
    return output
  }

  private suspend fun buildRunningSessionMap(
    client: HealthConnectClient,
    granted: Set<String>,
    session: ExerciseSessionRecord,
  ): Map<String, Any?> {
    val start = session.startTime
    val end = session.endTime
    val sourcePackage = session.metadata.dataOrigin.packageName
    val elapsedSec = maxOf(0L, Duration.between(start, end).seconds).toInt()
    val movingSec = resolveMovingSec(client, session, elapsedSec)
    val distanceMeters = if (granted.contains(READ_DISTANCE)) {
      resolveDistanceMeters(client, session)
    } else {
      0.0
    }

    val hrCadence = readHrAndCadenceInternal(
      client = client,
      granted = granted,
      start = start,
      end = end,
      preferredPackage = sourcePackage,
    )

    var avgHr: Int? = if (hrCadence.hrSamples.isNotEmpty()) {
      hrCadence.hrSamples.map { it.second }.average().roundToInt()
    } else {
      null
    }
    var maxHr: Int? = if (hrCadence.hrSamples.isNotEmpty()) {
      hrCadence.hrSamples.maxOf { it.second }
    } else {
      null
    }

    if ((avgHr == null || maxHr == null) && granted.contains(READ_HEART_RATE)) {
      try {
        val hrAgg = client.aggregate(
          AggregateRequest(
            metrics = setOf(HeartRateRecord.BPM_AVG, HeartRateRecord.BPM_MAX),
            timeRangeFilter = TimeRangeFilter.between(start, end),
          ),
        )
        if (avgHr == null) {
          hrAgg[HeartRateRecord.BPM_AVG]?.toInt()?.takeIf { it in 25..240 }?.let { avgHr = it }
        }
        if (maxHr == null) {
          hrAgg[HeartRateRecord.BPM_MAX]?.toInt()?.takeIf { it in 25..240 }?.let { maxHr = it }
        }
      } catch (_: Throwable) {
        // Optional aggregate fallback
      }
    }

    val avgCadenceSpm: Double? = if (hrCadence.cadenceSamples.isNotEmpty()) {
      round1(hrCadence.cadenceSamples.map { it.second }.average())
    } else {
      null
    }

    val routePoints: List<Map<String, Any?>> = when (val routeResult = session.exerciseRouteResult) {
      is ExerciseRouteResult.Data -> {
        routeResult.exerciseRoute.route.map { loc ->
          val pt = linkedMapOf<String, Any?>(
            "timestampMs" to loc.time.toEpochMilli(),
            "lat" to loc.latitude,
            "lon" to loc.longitude,
          )
          loc.altitude?.inMeters?.let { alt ->
            if (alt.isFinite()) {
              pt["elevationM"] = round2(alt)
            }
          }
          pt
        }
      }
      else -> emptyList()
    }

    val title = session.title?.trim()?.takeIf { it.isNotEmpty() }
      ?: if (session.exerciseType == ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL) {
        "Treadmill Run"
      } else {
        "Outdoor Run"
      }

    val map = linkedMapOf<String, Any?>(
      "id" to session.metadata.id,
      "startIso" to start.toString(),
      "endIso" to end.toString(),
      "title" to title,
      "exerciseType" to session.exerciseType,
      "sourcePackage" to sourcePackage,
      "distanceMeters" to round2(distanceMeters),
      "movingSec" to movingSec,
      "elapsedSec" to elapsedSec,
      "hrSamples" to hrCadence.hrSamples.map { (ts, bpm) ->
        mapOf("timestampMs" to ts, "hrBpm" to bpm)
      },
      "cadenceSamples" to hrCadence.cadenceSamples.map { (ts, spm) ->
        mapOf("timestampMs" to ts, "cadenceSpm" to spm)
      },
      "routePoints" to routePoints,
    )

    avgHr?.let { map["avgHr"] = it }
    maxHr?.let { map["maxHr"] = it }
    avgCadenceSpm?.let { map["avgCadenceSpm"] = it }

    return map
  }

  private suspend fun resolveMovingSec(
    client: HealthConnectClient,
    session: ExerciseSessionRecord,
    elapsedSec: Int,
  ): Int {
    val range = TimeRangeFilter.between(session.startTime, session.endTime)
    val aggSec = try {
      val agg = client.aggregate(
        AggregateRequest(
          metrics = setOf(ExerciseSessionRecord.EXERCISE_DURATION_TOTAL),
          timeRangeFilter = range,
          dataOriginFilter = setOf(session.metadata.dataOrigin),
        ),
      )
      agg[ExerciseSessionRecord.EXERCISE_DURATION_TOTAL]?.seconds?.toInt()
    } catch (_: Throwable) {
      null
    }

    if (aggSec != null && aggSec > 0) {
      return aggSec.coerceIn(0, maxOf(elapsedSec, aggSec))
    }

    // Fallback: subtract explicit PAUSE / REST segments if present
    val segments = session.segments
    if (segments.isNotEmpty()) {
      var pausedSec = 0L
      for (seg in segments) {
        if (
          seg.segmentType == ExerciseSegment.EXERCISE_SEGMENT_TYPE_PAUSE ||
          seg.segmentType == ExerciseSegment.EXERCISE_SEGMENT_TYPE_REST
        ) {
          pausedSec += maxOf(0L, Duration.between(seg.startTime, seg.endTime).seconds)
        }
      }
      if (pausedSec in 1 until elapsedSec.toLong()) {
        return (elapsedSec - pausedSec.toInt()).coerceAtLeast(0)
      }
    }

    return elapsedSec
  }

  private suspend fun resolveDistanceMeters(
    client: HealthConnectClient,
    session: ExerciseSessionRecord,
  ): Double {
    val range = TimeRangeFilter.between(session.startTime, session.endTime)

    // 1. Prefer aggregate scoped to the session's own data origin
    val originAgg = try {
      client.aggregate(
        AggregateRequest(
          metrics = setOf(DistanceRecord.DISTANCE_TOTAL),
          timeRangeFilter = range,
          dataOriginFilter = setOf(session.metadata.dataOrigin),
        ),
      )[DistanceRecord.DISTANCE_TOTAL]?.inMeters
    } catch (_: Throwable) {
      null
    }
    if (originAgg != null && originAgg.isFinite() && originAgg > 0.0) {
      return originAgg
    }

    // 2. Fallback to cross-source aggregate (e.g. companion sensor package wrote distance)
    val anyAgg = try {
      client.aggregate(
        AggregateRequest(
          metrics = setOf(DistanceRecord.DISTANCE_TOTAL),
          timeRangeFilter = range,
        ),
      )[DistanceRecord.DISTANCE_TOTAL]?.inMeters
    } catch (_: Throwable) {
      null
    }
    if (anyAgg != null && anyAgg.isFinite() && anyAgg > 0.0) {
      return anyAgg
    }

    // 3. Raw DistanceRecord sum fallback
    val records = readRecordsPaginated(
      client = client,
      recordType = DistanceRecord::class,
      timeRangeFilter = range,
    )
    if (records.isEmpty()) return 0.0

    val sameOrigin = records.filter {
      it.metadata.dataOrigin.packageName == session.metadata.dataOrigin.packageName
    }
    val chosen = if (sameOrigin.isNotEmpty()) sameOrigin else records
    return chosen.sumOf { rec ->
      val m = rec.distance.inMeters
      if (m.isFinite() && m > 0.0) m else 0.0
    }
  }

  private suspend fun readHrAndCadenceInternal(
    client: HealthConnectClient,
    granted: Set<String>,
    start: Instant,
    end: Instant,
    preferredPackage: String?,
  ): HrCadenceInternal {
    val startMs = start.toEpochMilli()
    val endMs = end.toEpochMilli()
    val range = TimeRangeFilter.between(start, end)
    val sources = TreeSet<String>()

    // 1. HeartRateRecord
    val hrByPkg = LinkedHashMap<String, TreeMap<Long, Int>>()
    if (granted.contains(READ_HEART_RATE)) {
      val hrRecords = readRecordsPaginated(
        client = client,
        recordType = HeartRateRecord::class,
        timeRangeFilter = range,
      )
      for (record in hrRecords) {
        val pkg = record.metadata.dataOrigin.packageName
        var matchedAny = false
        for (sample in record.samples) {
          val ts = sample.time.toEpochMilli()
          val bpm = sample.beatsPerMinute.toInt()
          if (ts in startMs..endMs && bpm in 25..240) {
            hrByPkg.getOrPut(pkg) { TreeMap() }[ts] = bpm
            matchedAny = true
          }
        }
        if (matchedAny && pkg.isNotBlank()) {
          sources.add(pkg)
        }
      }
    }

    val mergedHr = TreeMap<Long, Int>()
    if (!preferredPackage.isNullOrBlank() && !hrByPkg[preferredPackage].isNullOrEmpty()) {
      mergedHr.putAll(hrByPkg[preferredPackage]!!)
    } else {
      for (samples in hrByPkg.values) {
        mergedHr.putAll(samples)
      }
    }

    // 2. StepsCadenceRecord
    val cadenceByPkg = LinkedHashMap<String, TreeMap<Long, Double>>()
    if (granted.contains(READ_STEPS)) {
      val cadenceRecords = readRecordsPaginated(
        client = client,
        recordType = StepsCadenceRecord::class,
        timeRangeFilter = range,
      )
      for (record in cadenceRecords) {
        val pkg = record.metadata.dataOrigin.packageName
        var matchedAny = false
        for (sample in record.samples) {
          val ts = sample.time.toEpochMilli()
          val rate = sample.rate
          if (ts in startMs..endMs && rate.isFinite() && rate in 20.0..260.0) {
            cadenceByPkg.getOrPut(pkg) { TreeMap() }[ts] = round1(rate)
            matchedAny = true
          }
        }
        if (matchedAny && pkg.isNotBlank()) {
          sources.add(pkg)
        }
      }
    }

    val mergedCadence = TreeMap<Long, Double>()
    if (!preferredPackage.isNullOrBlank() && !cadenceByPkg[preferredPackage].isNullOrEmpty()) {
      mergedCadence.putAll(cadenceByPkg[preferredPackage]!!)
    } else {
      for (samples in cadenceByPkg.values) {
        mergedCadence.putAll(samples)
      }
    }

    // 3. StepsRecord fallback when StepsCadenceRecord has no samples
    if (mergedCadence.isEmpty() && granted.contains(READ_STEPS)) {
      val stepRecords = readRecordsPaginated(
        client = client,
        recordType = StepsRecord::class,
        timeRangeFilter = range,
      )
      val fallbackByPkg = LinkedHashMap<String, TreeMap<Long, Double>>()
      for (record in stepRecords) {
        val count = record.count
        if (count <= 0L) continue
        val recStartMs = record.startTime.toEpochMilli()
        val recEndMs = record.endTime.toEpochMilli()
        val durationSec = (recEndMs - recStartMs) / 1000.0
        if (durationSec < 5.0 || durationSec > 3600.0) continue
        val spm = count.toDouble() / (durationSec / 60.0)
        if (!spm.isFinite() || spm < 30.0 || spm > 260.0) continue

        val midMs = ((recStartMs + recEndMs) / 2L).coerceIn(startMs, endMs)
        val pkg = record.metadata.dataOrigin.packageName
        fallbackByPkg.getOrPut(pkg) { TreeMap() }[midMs] = round1(spm)
        if (pkg.isNotBlank()) {
          sources.add(pkg)
        }
      }

      if (!preferredPackage.isNullOrBlank() && !fallbackByPkg[preferredPackage].isNullOrEmpty()) {
        mergedCadence.putAll(fallbackByPkg[preferredPackage]!!)
      } else {
        for (samples in fallbackByPkg.values) {
          mergedCadence.putAll(samples)
        }
      }
    }

    return HrCadenceInternal(
      hrSamples = mergedHr.entries.map { it.key to it.value },
      cadenceSamples = mergedCadence.entries.map { it.key to it.value },
      sourcePackages = sources.toList(),
    )
  }

  private suspend fun <T : Record> readRecordsPaginated(
    client: HealthConnectClient,
    recordType: kotlin.reflect.KClass<T>,
    timeRangeFilter: TimeRangeFilter,
  ): List<T> {
    val collected = ArrayList<T>()
    var pageToken: String? = null
    var pages = 0

    while (pages < MAX_PAGES) {
      val response = try {
        client.readRecords(
          ReadRecordsRequest(
            recordType = recordType,
            timeRangeFilter = timeRangeFilter,
            pageSize = PAGE_SIZE,
            pageToken = pageToken,
          ),
        )
      } catch (_: SecurityException) {
        break
      } catch (_: RemoteException) {
        break
      } catch (_: Throwable) {
        break
      }

      collected.addAll(response.records)
      val nextToken = response.pageToken
      if (nextToken.isNullOrEmpty() || nextToken == pageToken) {
        break
      }
      pageToken = nextToken
      pages++
    }

    return collected
  }

  private fun parseIsoInstant(raw: String): Instant? {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return null
    return try {
      Instant.parse(trimmed)
    } catch (_: Throwable) {
      try {
        OffsetDateTime.parse(trimmed).toInstant()
      } catch (_: Throwable) {
        trimmed.toLongOrNull()?.let { Instant.ofEpochMilli(it) }
      }
    }
  }

  private fun round1(value: Double): Double = (value * 10.0).roundToLong() / 10.0

  private fun round2(value: Double): Double = (value * 100.0).roundToLong() / 100.0

  private fun emptyHrCadenceMap(): Map<String, Any> = mapOf(
    "hrSamples" to emptyList<Map<String, Any>>(),
    "cadenceSamples" to emptyList<Map<String, Any>>(),
    "sourcePackages" to emptyList<String>(),
  )
}
