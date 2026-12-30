package dev.openrunner.blesensors

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelUuid
import androidx.core.content.ContextCompat
import expo.modules.interfaces.permissions.PermissionsResponseListener
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.ArrayDeque
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class OpenRunnerBleSensorsModule : Module() {
  private val permissionRequestMutex = Mutex()
  private val pendingPermissionDeferred = AtomicReference<CompletableDeferred<Boolean>?>(null)

  private val stateLock = Any()

  private var bleThread: HandlerThread? = null
  private var bleHandler: Handler? = null

  private var isScanning = false
  private var activeScanCallback: ScanCallback? = null
  private var scanTimeoutRunnable: Runnable? = null
  private var scanFallbackRunnable: Runnable? = null
  private val discoveredDevices = ConcurrentHashMap<String, DiscoveredDeviceRecord>()

  private var activeGatt: BluetoothGatt? = null
  private var connectionStatus: String = STATUS_DISCONNECTED
  private var desiredDeviceId: String? = null
  private var desiredDeviceName: String? = null
  private var connectedDeviceId: String? = null
  private var connectedDeviceName: String? = null
  private var connectedAtMs: Long? = null
  private var hasHeartRateService: Boolean = false
  private var hasRscService: Boolean = false
  private var notificationsEnabled: Boolean = false
  private var batteryLevel: Int? = null
  private var reconnectAttempt: Int = 0
  private var lastError: String? = null
  private var reconnectRunnable: Runnable? = null

  private val gattOpQueue = ArrayDeque<GattOperation>()
  private var gattOpInFlight: GattOperation? = null
  private var gattOpTimeoutRunnable: Runnable? = null

  // Latest sensor snapshot
  private var latestHrBpm: Int? = null
  private var latestCadenceSpm: Int? = null
  private var latestSpeedMps: Double? = null
  private var latestSensorContact: Boolean? = null
  private var latestTimestampMs: Long? = null
  private var latestHrTimestampMs: Long? = null
  private var latestRscTimestampMs: Long? = null

  private data class DiscoveredDeviceRecord(
    val id: String,
    val name: String,
    val rssi: Int,
    val hasHeartRateService: Boolean,
    val hasRscService: Boolean,
    val serviceUuids: List<String>,
    val lastSeenMs: Long,
    val lastEmittedMs: Long,
  )

  private sealed class GattOperation {
    data class EnableNotification(val characteristic: BluetoothGattCharacteristic) : GattOperation()
    data class ReadCharacteristic(val characteristic: BluetoothGattCharacteristic) : GattOperation()
  }

  override fun definition() = ModuleDefinition {
    Name("OpenRunnerBleSensors")

    Events(
      EVENT_DEVICE_FOUND,
      EVENT_SENSOR_DATA,
      EVENT_CONNECTION_STATE,
    )

    OnDestroy {
      cleanupAll()
    }

    AsyncFunction("isSupportedAsync") Coroutine { ->
      val context = appContext.reactContext ?: return@Coroutine unsupportedMap("context_unavailable")
      buildSupportMap(context)
    }

    AsyncFunction("requestPermissionsAsync") Coroutine { ->
      val context = appContext.reactContext ?: return@Coroutine mapOf(
        "granted" to false,
        "missing" to requiredPermissions().toList(),
        "bluetoothEnabled" to false,
      )
      permissionRequestMutex.withLock {
        requestBlePermissionsInternal(context)
      }
    }

    AsyncFunction("startScanAsync") Coroutine { timeoutMs: Int? ->
      val context = appContext.reactContext ?: return@Coroutine false
      val safeTimeoutMs = (timeoutMs?.toLong() ?: DEFAULT_SCAN_TIMEOUT_MS)
        .coerceIn(MIN_SCAN_TIMEOUT_MS, MAX_SCAN_TIMEOUT_MS)
      startScanInternal(context, safeTimeoutMs)
    }

    AsyncFunction("stopScanAsync") Coroutine { ->
      val context = appContext.reactContext
      stopScanInternal(context, emitState = true)
      true
    }

    AsyncFunction("connectAsync") Coroutine { deviceId: String ->
      val context = appContext.reactContext ?: return@Coroutine false
      connectInternal(context, deviceId)
    }

    AsyncFunction("disconnectAsync") Coroutine { ->
      disconnectInternal(clearDesired = true, error = null)
      true
    }

    AsyncFunction("getConnectionStateAsync") Coroutine { ->
      snapshotConnectionStateMap()
    }

    AsyncFunction("getLatestSensorSnapshotAsync") Coroutine { ->
      snapshotSensorDataMap()
    }
  }

  private fun getOrCreateBleHandler(): Handler {
    synchronized(stateLock) {
      val existing = bleHandler
      val existingThread = bleThread
      if (existing != null && existingThread != null && existingThread.isAlive) {
        return existing
      }
      val thread = HandlerThread("OpenRunnerBleSensors").apply { start() }
      val handler = Handler(thread.looper)
      bleThread = thread
      bleHandler = handler
      return handler
    }
  }

  private fun getBluetoothManager(context: Context): BluetoothManager? {
    return try {
      context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    } catch (_: Throwable) {
      null
    }
  }

  private fun getBluetoothAdapter(context: Context): BluetoothAdapter? {
    return try {
      getBluetoothManager(context)?.adapter
    } catch (_: Throwable) {
      null
    }
  }

  private fun isBleHardwareSupported(context: Context): Boolean {
    return try {
      context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE) &&
        getBluetoothAdapter(context) != null
    } catch (_: Throwable) {
      false
    }
  }

  private fun isBluetoothEnabled(context: Context): Boolean {
    return try {
      getBluetoothAdapter(context)?.isEnabled == true
    } catch (_: Throwable) {
      false
    }
  }

  private fun requiredPermissions(): Array<String> {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      arrayOf(
        Manifest.permission.BLUETOOTH_SCAN,
        Manifest.permission.BLUETOOTH_CONNECT,
      )
    } else {
      arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
    }
  }

  private fun missingPermissions(context: Context): List<String> {
    return requiredPermissions().filter { perm ->
      ContextCompat.checkSelfPermission(context, perm) != PackageManager.PERMISSION_GRANTED
    }
  }

  private fun hasScanPermission(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.BLUETOOTH_SCAN,
      ) == PackageManager.PERMISSION_GRANTED
    } else {
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.ACCESS_FINE_LOCATION,
      ) == PackageManager.PERMISSION_GRANTED ||
        ContextCompat.checkSelfPermission(
          context,
          Manifest.permission.ACCESS_COARSE_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED
    }
  }

  private fun hasConnectPermission(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.BLUETOOTH_CONNECT,
      ) == PackageManager.PERMISSION_GRANTED
    } else {
      true
    }
  }

  private fun unsupportedMap(reason: String): Map<String, Any?> = mapOf(
    "supported" to false,
    "bluetoothEnabled" to false,
    "permissionsGranted" to false,
    "reason" to reason,
  )

  private fun buildSupportMap(context: Context): Map<String, Any?> {
    val supported = isBleHardwareSupported(context)
    val btEnabled = supported && isBluetoothEnabled(context)
    val permsGranted = missingPermissions(context).isEmpty()
    val reason: String? = when {
      !supported -> "ble_unsupported"
      !btEnabled -> "bluetooth_off"
      !permsGranted -> "permissions_required"
      else -> null
    }
    return mapOf(
      "supported" to supported,
      "bluetoothEnabled" to btEnabled,
      "permissionsGranted" to permsGranted,
      "reason" to reason,
    )
  }

  private suspend fun requestBlePermissionsInternal(context: Context): Map<String, Any?> {
    val missingBefore = missingPermissions(context)
    if (missingBefore.isEmpty()) {
      return mapOf(
        "granted" to true,
        "missing" to emptyList<String>(),
        "bluetoothEnabled" to isBluetoothEnabled(context),
      )
    }

    val permissionsManager = appContext.permissions
    if (permissionsManager == null) {
      return mapOf(
        "granted" to false,
        "missing" to missingBefore,
        "bluetoothEnabled" to isBluetoothEnabled(context),
      )
    }

    val deferred = CompletableDeferred<Boolean>()
    pendingPermissionDeferred.set(deferred)

    try {
      permissionsManager.askForPermissions(
        PermissionsResponseListener { _ ->
          if (!deferred.isCompleted) {
            deferred.complete(true)
          }
        },
        *missingBefore.toTypedArray(),
      )
      deferred.await()
    } catch (_: Throwable) {
      // Fall through to re-check current granted permissions
    } finally {
      pendingPermissionDeferred.compareAndSet(deferred, null)
    }

    val missingAfter = missingPermissions(context)
    return mapOf(
      "granted" to missingAfter.isEmpty(),
      "missing" to missingAfter,
      "bluetoothEnabled" to isBluetoothEnabled(context),
    )
  }

  @SuppressLint("MissingPermission")
  private fun startScanInternal(context: Context, timeoutMs: Long): Boolean {
    if (!isBleHardwareSupported(context)) {
      updateErrorAndEmit("ble_unsupported")
      return false
    }
    if (!isBluetoothEnabled(context)) {
      updateErrorAndEmit("bluetooth_off")
      return false
    }
    if (!hasScanPermission(context)) {
      updateErrorAndEmit("permissions_required")
      return false
    }

    val scanner = try {
      getBluetoothAdapter(context)?.bluetoothLeScanner
    } catch (_: Throwable) {
      null
    }
    if (scanner == null) {
      updateErrorAndEmit("scanner_unavailable")
      return false
    }

    stopScanInternal(context, emitState = false)
    discoveredDevices.clear()

    // Also surface already GATT-connected wearables (e.g. Xiaomi Watch HR broadcast
    // already bonded/connected via Mi Fitness) if their name matches HR/watch patterns.
    emitKnownConnectedGattDevices(context)

    val handler = getOrCreateBleHandler()
    val scanSettings = ScanSettings.Builder()
      .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
      .build()

    val primaryFilters = listOf(
      ScanFilter.Builder().setServiceUuid(ParcelUuid(HEART_RATE_SERVICE_UUID)).build(),
      ScanFilter.Builder().setServiceUuid(ParcelUuid(RSC_SERVICE_UUID)).build(),
    )

    val primaryCallback = createScanCallback(context, filterFreeMode = false)

    val started = try {
      scanner.startScan(primaryFilters, scanSettings, primaryCallback)
      true
    } catch (_: SecurityException) {
      updateErrorAndEmit("permissions_required")
      false
    } catch (_: Throwable) {
      // Some OEM stacks reject multi-filter scans; fall back directly to filter-free scan.
      startFilterFreeScan(context, scanner, scanSettings)
    }

    if (!started) {
      return false
    }

    synchronized(stateLock) {
      isScanning = true
      if (activeScanCallback == null) {
        activeScanCallback = primaryCallback
      }
      lastError = null
    }

    // Schedule fallback filter-free scan if no HR device was discovered by hardware filters
    // (Xiaomi Watch HR Broadcast on some MIUI/HyperOS builds omits 0x180D from primary ADV_IND).
    if (timeoutMs > FALLBACK_SCAN_DELAY_MS + 1_500L) {
      val fallbackTask = Runnable {
        val shouldSwitch = synchronized(stateLock) {
          isScanning && discoveredDevices.values.none { it.hasHeartRateService }
        }
        if (shouldSwitch && isBluetoothEnabled(context) && hasScanPermission(context)) {
          val currentScanner = try {
            getBluetoothAdapter(context)?.bluetoothLeScanner
          } catch (_: Throwable) {
            null
          }
          if (currentScanner != null) {
            stopActiveScannerOnly(currentScanner)
            startFilterFreeScan(context, currentScanner, scanSettings)
          }
        }
      }
      synchronized(stateLock) {
        scanFallbackRunnable = fallbackTask
      }
      handler.postDelayed(fallbackTask, FALLBACK_SCAN_DELAY_MS)
    }

    val timeoutTask = Runnable {
      stopScanInternal(context, emitState = true)
    }
    synchronized(stateLock) {
      scanTimeoutRunnable = timeoutTask
    }
    handler.postDelayed(timeoutTask, timeoutMs)

    emitConnectionState()
    return true
  }

  @SuppressLint("MissingPermission")
  private fun startFilterFreeScan(
    context: Context,
    scanner: BluetoothLeScanner,
    settings: ScanSettings,
  ): Boolean {
    if (!hasScanPermission(context)) return false
    val fallbackCallback = createScanCallback(context, filterFreeMode = true)
    return try {
      scanner.startScan(emptyList(), settings, fallbackCallback)
      synchronized(stateLock) {
        activeScanCallback = fallbackCallback
      }
      true
    } catch (_: SecurityException) {
      false
    } catch (_: Throwable) {
      false
    }
  }

  @SuppressLint("MissingPermission")
  private fun emitKnownConnectedGattDevices(context: Context) {
    if (!hasConnectPermission(context)) return
    val manager = getBluetoothManager(context) ?: return
    val connected = try {
      manager.getConnectedDevices(BluetoothProfile.GATT)
    } catch (_: Throwable) {
      emptyList()
    }
    val now = System.currentTimeMillis()
    for (device in connected) {
      val address = device.address ?: continue
      val name = try {
        device.name?.trim()
      } catch (_: SecurityException) {
        null
      }
      if (name.isNullOrEmpty() || !isLikelyRunningSensorName(name)) continue

      val record = DiscoveredDeviceRecord(
        id = address,
        name = name,
        rssi = -55,
        hasHeartRateService = true,
        hasRscService = isLikelyRscName(name),
        serviceUuids = listOf(HEART_RATE_SERVICE_UUID.toString()),
        lastSeenMs = now,
        lastEmittedMs = now,
      )
      discoveredDevices[address] = record
      emitDeviceFound(record)
    }
  }

  private fun createScanCallback(context: Context, filterFreeMode: Boolean): ScanCallback {
    return object : ScanCallback() {
      override fun onScanResult(callbackType: Int, result: ScanResult?) {
        if (result == null) return
        handleScanResult(context, result, filterFreeMode)
      }

      override fun onBatchScanResults(results: MutableList<ScanResult>?) {
        if (results.isNullOrEmpty()) return
        for (result in results) {
          handleScanResult(context, result, filterFreeMode)
        }
      }

      override fun onScanFailed(errorCode: Int) {
        synchronized(stateLock) {
          isScanning = false
          activeScanCallback = null
          lastError = "scan_failed_$errorCode"
        }
        emitConnectionState()
      }
    }
  }

  @SuppressLint("MissingPermission")
  private fun handleScanResult(context: Context, result: ScanResult, filterFreeMode: Boolean) {
    val device = result.device ?: return
    val deviceId = device.address ?: return
    val scanRecord = result.scanRecord

    val advertisedUuids = LinkedHashSet<UUID>()
    scanRecord?.serviceUuids?.forEach { parcelUuid ->
      advertisedUuids.add(parcelUuid.uuid)
    }
    scanRecord?.serviceData?.keys?.forEach { parcelUuid ->
      advertisedUuids.add(parcelUuid.uuid)
    }

    val hasHrUuid = advertisedUuids.any { it == HEART_RATE_SERVICE_UUID }
    val hasRscUuid = advertisedUuids.any { it == RSC_SERVICE_UUID }

    val recordName = scanRecord?.deviceName?.trim()?.takeIf { it.isNotEmpty() }
    val deviceName = if (hasConnectPermission(context)) {
      try {
        device.name?.trim()?.takeIf { it.isNotEmpty() }
      } catch (_: SecurityException) {
        null
      }
    } else {
      null
    }
    val resolvedName = recordName ?: deviceName

    if (filterFreeMode && !hasHrUuid && !hasRscUuid) {
      if (resolvedName == null || !isLikelyRunningSensorName(resolvedName)) {
        return
      }
    }

    val now = System.currentTimeMillis()
    val displayName = resolvedName ?: "BLE Sensor (${deviceId.takeLast(5)})"
    val previous = discoveredDevices[deviceId]
    val mergedHr = hasHrUuid || (previous?.hasHeartRateService == true)
    val mergedRsc = hasRscUuid || (previous?.hasRscService == true)
    val mergedUuids = LinkedHashSet<String>().apply {
      previous?.serviceUuids?.let { addAll(it) }
      advertisedUuids.forEach { add(it.toString()) }
    }.toList()

    val shouldEmit = previous == null ||
      previous.name != displayName ||
      previous.hasHeartRateService != mergedHr ||
      previous.hasRscService != mergedRsc ||
      (now - previous.lastEmittedMs >= 1_200L && kotlin.math.abs(result.rssi - previous.rssi) >= 4)

    val updated = DiscoveredDeviceRecord(
      id = deviceId,
      name = displayName,
      rssi = result.rssi,
      hasHeartRateService = mergedHr,
      hasRscService = mergedRsc,
      serviceUuids = mergedUuids,
      lastSeenMs = now,
      lastEmittedMs = if (shouldEmit) now else (previous?.lastEmittedMs ?: now),
    )
    discoveredDevices[deviceId] = updated

    if (shouldEmit) {
      emitDeviceFound(updated)
    }
  }

  private fun isLikelyRunningSensorName(name: String): Boolean {
    val lower = name.lowercase(Locale.US)
    return KNOWN_SENSOR_NAME_KEYWORDS.any { keyword -> lower.contains(keyword) }
  }

  private fun isLikelyRscName(name: String): Boolean {
    val lower = name.lowercase(Locale.US)
    return lower.contains("stryd") ||
      lower.contains("footpod") ||
      lower.contains("runpod") ||
      lower.contains("rsc") ||
      lower.contains("cadence")
  }

  @SuppressLint("MissingPermission")
  private fun stopActiveScannerOnly(scanner: BluetoothLeScanner?) {
    val callback = synchronized(stateLock) {
      val cb = activeScanCallback
      activeScanCallback = null
      cb
    }
    if (callback != null && scanner != null) {
      try {
        scanner.stopScan(callback)
      } catch (_: SecurityException) {
        // Ignore
      } catch (_: Throwable) {
        // Ignore
      }
    }
  }

  @SuppressLint("MissingPermission")
  private fun stopScanInternal(context: Context?, emitState: Boolean) {
    val handler = synchronized(stateLock) { bleHandler }
    val timeoutTask: Runnable?
    val fallbackTask: Runnable?
    val wasScanning: Boolean

    synchronized(stateLock) {
      wasScanning = isScanning
      isScanning = false
      timeoutTask = scanTimeoutRunnable
      scanTimeoutRunnable = null
      fallbackTask = scanFallbackRunnable
      scanFallbackRunnable = null
    }

    if (handler != null) {
      timeoutTask?.let { handler.removeCallbacks(it) }
      fallbackTask?.let { handler.removeCallbacks(it) }
    }

    val scanner = if (context != null && hasScanPermission(context)) {
      try {
        getBluetoothAdapter(context)?.bluetoothLeScanner
      } catch (_: Throwable) {
        null
      }
    } else {
      null
    }
    stopActiveScannerOnly(scanner)

    if (emitState && wasScanning) {
      emitConnectionState()
    }
  }

  @SuppressLint("MissingPermission")
  private fun connectInternal(context: Context, rawDeviceId: String): Boolean {
    val deviceId = rawDeviceId.trim().uppercase(Locale.US)
    if (!BluetoothAdapter.checkBluetoothAddress(deviceId)) {
      updateErrorAndEmit("invalid_device_id")
      return false
    }
    if (!isBleHardwareSupported(context)) {
      updateErrorAndEmit("ble_unsupported")
      return false
    }
    if (!isBluetoothEnabled(context)) {
      updateErrorAndEmit("bluetooth_off")
      return false
    }
    if (!hasConnectPermission(context)) {
      updateErrorAndEmit("permissions_required")
      return false
    }

    // Stop scanning before connecting for reliable Android BLE GATT handshakes.
    stopScanInternal(context, emitState = false)

    val adapter = getBluetoothAdapter(context)
    if (adapter == null) {
      updateErrorAndEmit("bluetooth_off")
      return false
    }

    val device = try {
      adapter.getRemoteDevice(deviceId)
    } catch (_: Throwable) {
      updateErrorAndEmit("invalid_device_id")
      return false
    }

    val cachedName = discoveredDevices[deviceId]?.name
    val btName = try {
      device.name?.trim()?.takeIf { it.isNotEmpty() }
    } catch (_: SecurityException) {
      null
    }
    val resolvedName = cachedName ?: btName ?: "BLE Sensor (${deviceId.takeLast(5)})"

    val appCtx = context.applicationContext
    val handler = getOrCreateBleHandler()

    synchronized(stateLock) {
      reconnectRunnable?.let { handler.removeCallbacks(it) }
      reconnectRunnable = null
      desiredDeviceId = deviceId
      desiredDeviceName = resolvedName
      reconnectAttempt = 0
      lastError = null
    }

    closeActiveGattLocked()

    return openGattConnection(appCtx, device, resolvedName, isReconnect = false)
  }

  @SuppressLint("MissingPermission")
  private fun openGattConnection(
    appCtx: Context,
    device: BluetoothDevice,
    resolvedName: String,
    isReconnect: Boolean,
  ): Boolean {
    if (!hasConnectPermission(appCtx) || !isBluetoothEnabled(appCtx)) {
      synchronized(stateLock) {
        connectionStatus = STATUS_DISCONNECTED
        lastError = if (!isBluetoothEnabled(appCtx)) "bluetooth_off" else "permissions_required"
      }
      emitConnectionState()
      return false
    }

    synchronized(stateLock) {
      connectionStatus = if (isReconnect) STATUS_RECONNECTING else STATUS_CONNECTING
      connectedDeviceId = device.address
      connectedDeviceName = resolvedName
      connectedAtMs = null
      hasHeartRateService = false
      hasRscService = false
      notificationsEnabled = false
      clearGattQueueLocked()
    }
    emitConnectionState()

    val gatt = try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        device.connectGatt(appCtx, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
      } else {
        device.connectGatt(appCtx, false, gattCallback)
      }
    } catch (_: SecurityException) {
      updateErrorAndEmit("permissions_required")
      null
    } catch (_: Throwable) {
      updateErrorAndEmit("gatt_connect_failed")
      null
    }

    if (gatt == null) {
      synchronized(stateLock) {
        connectionStatus = STATUS_DISCONNECTED
      }
      emitConnectionState()
      return false
    }

    synchronized(stateLock) {
      activeGatt = gatt
    }
    return true
  }

  @SuppressLint("MissingPermission")
  private fun closeActiveGattLocked() {
    val gattToClose: BluetoothGatt?
    synchronized(stateLock) {
      gattToClose = activeGatt
      activeGatt = null
      clearGattQueueLocked()
    }
    if (gattToClose != null) {
      try {
        gattToClose.disconnect()
      } catch (_: Throwable) {
        // Ignore
      }
      try {
        gattToClose.close()
      } catch (_: Throwable) {
        // Ignore
      }
    }
  }

  private fun clearGattQueueLocked() {
    gattOpQueue.clear()
    gattOpInFlight = null
    val handler = bleHandler
    val timeoutTask = gattOpTimeoutRunnable
    gattOpTimeoutRunnable = null
    if (handler != null && timeoutTask != null) {
      handler.removeCallbacks(timeoutTask)
    }
  }

  private fun disconnectInternal(clearDesired: Boolean, error: String?) {
    val handler = synchronized(stateLock) { bleHandler }
    synchronized(stateLock) {
      reconnectRunnable?.let { handler?.removeCallbacks(it) }
      reconnectRunnable = null
      if (clearDesired) {
        desiredDeviceId = null
        desiredDeviceName = null
        reconnectAttempt = 0
        resetLatestSensorReadingsLocked()
      }
      connectionStatus = STATUS_DISCONNECTED
      connectedDeviceId = null
      connectedDeviceName = null
      connectedAtMs = null
      hasHeartRateService = false
      hasRscService = false
      notificationsEnabled = false
      batteryLevel = null
      lastError = error
    }
    closeActiveGattLocked()
    emitConnectionState()
    if (clearDesired) {
      emitSensorData()
    }
  }

  private fun resetLatestSensorReadingsLocked() {
    latestHrBpm = null
    latestCadenceSpm = null
    latestSpeedMps = null
    latestSensorContact = null
    latestTimestampMs = null
    latestHrTimestampMs = null
    latestRscTimestampMs = null
  }

  private fun scheduleReconnectIfDesired() {
    val context = appContext.reactContext?.applicationContext ?: return
    val handler = getOrCreateBleHandler()

    val targetId: String
    val targetName: String
    val attempt: Int

    synchronized(stateLock) {
      val desired = desiredDeviceId ?: return
      if (reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
        desiredDeviceId = null
        desiredDeviceName = null
        connectionStatus = STATUS_DISCONNECTED
        connectedDeviceId = null
        connectedDeviceName = null
        connectedAtMs = null
        hasHeartRateService = false
        hasRscService = false
        notificationsEnabled = false
        lastError = "reconnect_exhausted"
        emitConnectionState()
        return
      }
      reconnectAttempt += 1
      attempt = reconnectAttempt
      targetId = desired
      targetName = desiredDeviceName ?: "BLE Sensor (${desired.takeLast(5)})"
      connectionStatus = STATUS_RECONNECTING
      connectedDeviceId = targetId
      connectedDeviceName = targetName
      connectedAtMs = null
      hasHeartRateService = false
      hasRscService = false
      notificationsEnabled = false
      reconnectRunnable?.let { handler.removeCallbacks(it) }
    }

    emitConnectionState()

    val delayMs = RECONNECT_BACKOFF_MS[(attempt - 1).coerceAtMost(RECONNECT_BACKOFF_MS.lastIndex)]
    val runnable = Runnable {
      val stillDesired = synchronized(stateLock) { desiredDeviceId == targetId }
      if (!stillDesired) return@Runnable
      if (!isBluetoothEnabled(context) || !hasConnectPermission(context)) {
        disconnectInternal(
          clearDesired = true,
          error = if (!isBluetoothEnabled(context)) "bluetooth_off" else "permissions_required",
        )
        return@Runnable
      }
      val adapter = getBluetoothAdapter(context)
      val device = try {
        adapter?.getRemoteDevice(targetId)
      } catch (_: Throwable) {
        null
      }
      if (device == null) {
        disconnectInternal(clearDesired = true, error = "invalid_device_id")
        return@Runnable
      }
      openGattConnection(context, device, targetName, isReconnect = true)
    }

    synchronized(stateLock) {
      reconnectRunnable = runnable
    }
    handler.postDelayed(runnable, delayMs)
  }

  private val gattCallback = object : BluetoothGattCallback() {
    @SuppressLint("MissingPermission")
    override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
      val isCurrent = synchronized(stateLock) { gatt == activeGatt }
      if (!isCurrent) {
        try {
          gatt.close()
        } catch (_: Throwable) {
          // Ignore stale GATT
        }
        return
      }

      if (status == BluetoothGatt.GATT_SUCCESS && newState == BluetoothProfile.STATE_CONNECTED) {
        val context = appContext.reactContext?.applicationContext
        val deviceName = if (context != null && hasConnectPermission(context)) {
          try {
            gatt.device?.name?.trim()?.takeIf { it.isNotEmpty() }
          } catch (_: SecurityException) {
            null
          }
        } else {
          null
        }

        synchronized(stateLock) {
          connectionStatus = STATUS_CONNECTED
          connectedDeviceId = gatt.device?.address ?: desiredDeviceId
          if (deviceName != null) {
            connectedDeviceName = deviceName
            desiredDeviceName = deviceName
          }
          connectedAtMs = System.currentTimeMillis()
          reconnectAttempt = 0
          lastError = null
          clearGattQueueLocked()
        }
        emitConnectionState()

        val handler = getOrCreateBleHandler()
        handler.postDelayed({
          val stillActive = synchronized(stateLock) { activeGatt == gatt }
          if (!stillActive) return@postDelayed
          try {
            val startedDiscovery = gatt.discoverServices()
            if (!startedDiscovery) {
              updateErrorAndEmit("service_discovery_failed")
            }
          } catch (_: SecurityException) {
            updateErrorAndEmit("permissions_required")
          } catch (_: Throwable) {
            updateErrorAndEmit("service_discovery_failed")
          }
        }, 120L)
        return
      }

      // Disconnected or link error
      synchronized(stateLock) {
        if (activeGatt == gatt) {
          activeGatt = null
        }
        clearGattQueueLocked()
      }
      try {
        gatt.close()
      } catch (_: Throwable) {
        // Ignore
      }

      val shouldReconnect = synchronized(stateLock) { desiredDeviceId != null }
      if (shouldReconnect) {
        synchronized(stateLock) {
          lastError = if (status != BluetoothGatt.GATT_SUCCESS) "gatt_status_$status" else null
        }
        scheduleReconnectIfDesired()
      } else {
        synchronized(stateLock) {
          connectionStatus = STATUS_DISCONNECTED
          connectedDeviceId = null
          connectedDeviceName = null
          connectedAtMs = null
          hasHeartRateService = false
          hasRscService = false
          notificationsEnabled = false
          batteryLevel = null
        }
        emitConnectionState()
      }
    }

    override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
      val isCurrent = synchronized(stateLock) { gatt == activeGatt }
      if (!isCurrent) return

      if (status != BluetoothGatt.GATT_SUCCESS) {
        updateErrorAndEmit("service_discovery_failed_$status")
        return
      }

      val hrChar = gatt.getService(HEART_RATE_SERVICE_UUID)
        ?.getCharacteristic(HEART_RATE_MEASUREMENT_UUID)
      val rscChar = gatt.getService(RSC_SERVICE_UUID)
        ?.getCharacteristic(RSC_MEASUREMENT_UUID)
      val batteryChar = gatt.getService(BATTERY_SERVICE_UUID)
        ?.getCharacteristic(BATTERY_LEVEL_UUID)

      synchronized(stateLock) {
        hasHeartRateService = hrChar != null
        hasRscService = rscChar != null
        clearGattQueueLocked()
        if (hrChar != null) {
          gattOpQueue.addLast(GattOperation.EnableNotification(hrChar))
        }
        if (rscChar != null) {
          gattOpQueue.addLast(GattOperation.EnableNotification(rscChar))
        }
        if (batteryChar != null && (batteryChar.properties and BluetoothGattCharacteristic.PROPERTY_READ) != 0) {
          gattOpQueue.addLast(GattOperation.ReadCharacteristic(batteryChar))
        }
        if (hrChar == null && rscChar == null) {
          lastError = "no_supported_services"
        }
      }

      emitConnectionState()
      drainNextGattOperation(gatt)
    }

    override fun onDescriptorWrite(
      gatt: BluetoothGatt,
      descriptor: BluetoothGattDescriptor,
      status: Int,
    ) {
      val isCurrent = synchronized(stateLock) { gatt == activeGatt }
      if (!isCurrent) return

      if (status == BluetoothGatt.GATT_SUCCESS && descriptor.uuid == CCCD_UUID) {
        synchronized(stateLock) {
          notificationsEnabled = true
        }
      }
      finishCurrentGattOperation(gatt)
    }

    override fun onCharacteristicRead(
      gatt: BluetoothGatt,
      characteristic: BluetoothGattCharacteristic,
      value: ByteArray,
      status: Int,
    ) {
      val isCurrent = synchronized(stateLock) { gatt == activeGatt }
      if (!isCurrent) return
      if (status == BluetoothGatt.GATT_SUCCESS) {
        handleCharacteristicReadValue(characteristic.uuid, value)
      }
      finishCurrentGattOperation(gatt)
    }

    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun onCharacteristicRead(
      gatt: BluetoothGatt,
      characteristic: BluetoothGattCharacteristic,
      status: Int,
    ) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return
      val isCurrent = synchronized(stateLock) { gatt == activeGatt }
      if (!isCurrent) return
      if (status == BluetoothGatt.GATT_SUCCESS) {
        characteristic.value?.let { handleCharacteristicReadValue(characteristic.uuid, it) }
      }
      finishCurrentGattOperation(gatt)
    }

    override fun onCharacteristicChanged(
      gatt: BluetoothGatt,
      characteristic: BluetoothGattCharacteristic,
      value: ByteArray,
    ) {
      handleCharacteristicNotification(gatt, characteristic.uuid, value)
    }

    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun onCharacteristicChanged(
      gatt: BluetoothGatt,
      characteristic: BluetoothGattCharacteristic,
    ) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return
      val value = characteristic.value ?: return
      handleCharacteristicNotification(gatt, characteristic.uuid, value)
    }
  }

  @SuppressLint("MissingPermission")
  private fun drainNextGattOperation(gatt: BluetoothGatt) {
    val context = appContext.reactContext?.applicationContext ?: return
    if (!hasConnectPermission(context)) {
      updateErrorAndEmit("permissions_required")
      return
    }

    val handler = getOrCreateBleHandler()

    val nextOp: GattOperation = synchronized(stateLock) {
      if (activeGatt != gatt) return
      if (gattOpInFlight != null) return
      val polled = gattOpQueue.pollFirst()
      if (polled == null) {
        // All queued descriptor writes & reads finished
        emitConnectionState()
        return
      }
      gattOpInFlight = polled
      polled
    }

    // Safety guard so a dropped BLE callback never stalls the queue
    val timeoutTask = Runnable {
      finishCurrentGattOperation(gatt)
    }
    synchronized(stateLock) {
      gattOpTimeoutRunnable?.let { handler.removeCallbacks(it) }
      gattOpTimeoutRunnable = timeoutTask
    }
    handler.postDelayed(timeoutTask, GATT_OP_TIMEOUT_MS)

    val initiated = when (nextOp) {
      is GattOperation.EnableNotification -> enableCharacteristicNotification(gatt, nextOp.characteristic)
      is GattOperation.ReadCharacteristic -> {
        try {
          gatt.readCharacteristic(nextOp.characteristic)
        } catch (_: Throwable) {
          false
        }
      }
    }

    if (!initiated) {
      finishCurrentGattOperation(gatt)
    }
  }

  @SuppressLint("MissingPermission")
  private fun enableCharacteristicNotification(
    gatt: BluetoothGatt,
    characteristic: BluetoothGattCharacteristic,
  ): Boolean {
    return try {
      val localEnabled = gatt.setCharacteristicNotification(characteristic, true)
      if (!localEnabled) return false

      val cccd = characteristic.getDescriptor(CCCD_UUID)
      if (cccd == null) {
        // Some non-standard peripherals notify without exposing a CCCD descriptor
        synchronized(stateLock) {
          notificationsEnabled = true
        }
        return false
      }

      val props = characteristic.properties
      val descriptorValue = when {
        (props and BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0 ->
          BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
        (props and BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0 ->
          BluetoothGattDescriptor.ENABLE_INDICATION_VALUE
        else -> BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        gatt.writeDescriptor(cccd, descriptorValue) == BluetoothStatusCodes.SUCCESS
      } else {
        @Suppress("DEPRECATION")
        cccd.value = descriptorValue
        @Suppress("DEPRECATION")
        gatt.writeDescriptor(cccd)
      }
    } catch (_: SecurityException) {
      updateErrorAndEmit("permissions_required")
      false
    } catch (_: Throwable) {
      false
    }
  }

  private fun finishCurrentGattOperation(gatt: BluetoothGatt) {
    val handler = synchronized(stateLock) { bleHandler }
    synchronized(stateLock) {
      if (activeGatt != gatt) return
      gattOpInFlight = null
      gattOpTimeoutRunnable?.let { handler?.removeCallbacks(it) }
      gattOpTimeoutRunnable = null
    }
    drainNextGattOperation(gatt)
  }

  private fun handleCharacteristicReadValue(uuid: UUID, value: ByteArray) {
    if (uuid == BATTERY_LEVEL_UUID && value.isNotEmpty()) {
      val level = (value[0].toInt() and 0xFF).coerceIn(0, 100)
      synchronized(stateLock) {
        batteryLevel = level
      }
      emitConnectionState()
    }
  }

  private fun handleCharacteristicNotification(gatt: BluetoothGatt, uuid: UUID, value: ByteArray) {
    val isCurrent = synchronized(stateLock) { gatt == activeGatt }
    if (!isCurrent || value.isEmpty()) return

    val now = System.currentTimeMillis()
    var updated = false

    when (uuid) {
      HEART_RATE_MEASUREMENT_UUID -> {
        val parsed = parseHeartRateMeasurement(value)
        if (parsed != null) {
          synchronized(stateLock) {
            latestHrBpm = parsed.hrBpm
            latestSensorContact = parsed.sensorContactDetected
            latestHrTimestampMs = now
            latestTimestampMs = now
          }
          updated = true
        }
      }
      RSC_MEASUREMENT_UUID -> {
        val parsed = parseRscMeasurement(value)
        if (parsed != null) {
          synchronized(stateLock) {
            latestSpeedMps = parsed.speedMps
            if (parsed.cadenceSpm != null) {
              latestCadenceSpm = parsed.cadenceSpm
            }
            latestRscTimestampMs = now
            latestTimestampMs = now
          }
          updated = true
        }
      }
    }

    if (updated) {
      emitSensorData()
    }
  }

  private data class ParsedHrMeasurement(
    val hrBpm: Int,
    val sensorContactDetected: Boolean?,
  )

  private fun parseHeartRateMeasurement(value: ByteArray): ParsedHrMeasurement? {
    if (value.size < 2) return null
    val flags = value[0].toInt() and 0xFF
    val isUint16 = (flags and 0x01) != 0

    val hrBpm = if (isUint16) {
      if (value.size < 3) return null
      (value[1].toInt() and 0xFF) or ((value[2].toInt() and 0xFF) shl 8)
    } else {
      value[1].toInt() and 0xFF
    }

    // Ignore invalid 0 BPM or out-of-range physiological readings
    if (hrBpm <= 0 || hrBpm > 250) return null

    val contactBits = (flags shr 1) and 0x03
    val contactDetected: Boolean? = when (contactBits) {
      2 -> false
      3 -> true
      else -> null
    }

    return ParsedHrMeasurement(
      hrBpm = hrBpm,
      sensorContactDetected = contactDetected,
    )
  }

  private data class ParsedRscMeasurement(
    val speedMps: Double,
    val cadenceSpm: Int?,
  )

  private fun parseRscMeasurement(value: ByteArray): ParsedRscMeasurement? {
    // Byte 0: flags, Bytes 1..2: uint16 LE speed (1/256 m/s), Byte 3: uint8 cadence
    if (value.size < 4) return null
    val rawSpeed = (value[1].toInt() and 0xFF) or ((value[2].toInt() and 0xFF) shl 8)
    val speedMps = rawSpeed.toDouble() / 256.0
    val rawCadence = value[3].toInt() and 0xFF

    val normalizedCadence: Int? = when {
      rawCadence == 0 -> 0
      rawCadence in 45..110 -> rawCadence * 2
      rawCadence in 111..240 -> rawCadence
      else -> null
    }

    return ParsedRscMeasurement(
      speedMps = speedMps,
      cadenceSpm = normalizedCadence,
    )
  }

  private fun updateErrorAndEmit(error: String) {
    synchronized(stateLock) {
      lastError = error
    }
    emitConnectionState()
  }

  private fun emitDeviceFound(device: DiscoveredDeviceRecord) {
    val payload = mapOf(
      "id" to device.id,
      "name" to device.name,
      "rssi" to device.rssi,
      "hasHeartRateService" to device.hasHeartRateService,
      "hasRscService" to device.hasRscService,
      "serviceUuids" to device.serviceUuids,
      "lastSeenMs" to device.lastSeenMs,
    )
    safeSendEvent(EVENT_DEVICE_FOUND, payload)
  }

  private fun snapshotConnectionStateMap(): Map<String, Any?> {
    synchronized(stateLock) {
      return mapOf(
        "status" to connectionStatus,
        "deviceId" to connectedDeviceId,
        "deviceName" to connectedDeviceName,
        "isScanning" to isScanning,
        "hasHeartRateService" to hasHeartRateService,
        "hasRscService" to hasRscService,
        "notificationsEnabled" to notificationsEnabled,
        "batteryLevel" to batteryLevel,
        "reconnectAttempt" to reconnectAttempt,
        "connectedAtMs" to connectedAtMs,
        "lastError" to lastError,
      )
    }
  }

  private fun snapshotSensorDataMap(): Map<String, Any?> {
    synchronized(stateLock) {
      val hasHr = latestHrBpm != null
      val hasRsc = latestCadenceSpm != null || latestSpeedMps != null
      val source = when {
        hasHr && hasRsc -> "ble_combo"
        hasHr -> "ble_hr"
        hasRsc -> "ble_rsc"
        else -> "none"
      }
      return mapOf(
        "hrBpm" to latestHrBpm,
        "cadenceSpm" to latestCadenceSpm,
        "speedMps" to latestSpeedMps,
        "batteryLevel" to batteryLevel,
        "sensorContactDetected" to latestSensorContact,
        "timestampMs" to latestTimestampMs,
        "lastHrTimestampMs" to latestHrTimestampMs,
        "lastRscTimestampMs" to latestRscTimestampMs,
        "deviceId" to connectedDeviceId,
        "deviceName" to connectedDeviceName,
        "source" to source,
      )
    }
  }

  private fun emitConnectionState() {
    safeSendEvent(EVENT_CONNECTION_STATE, snapshotConnectionStateMap())
  }

  private fun emitSensorData() {
    safeSendEvent(EVENT_SENSOR_DATA, snapshotSensorDataMap())
  }

  private fun safeSendEvent(name: String, body: Map<String, Any?>) {
    try {
      sendEvent(name, body)
    } catch (_: Throwable) {
      // Ignore event emission errors during module teardown or detached JS runtime
    }
  }

  private fun cleanupAll() {
    pendingPermissionDeferred.getAndSet(null)?.let { deferred ->
      if (!deferred.isCompleted) {
        deferred.complete(false)
      }
    }
    stopScanInternal(appContext.reactContext, emitState = false)
    val threadToQuit: HandlerThread?
    synchronized(stateLock) {
      desiredDeviceId = null
      desiredDeviceName = null
      reconnectRunnable?.let { bleHandler?.removeCallbacks(it) }
      reconnectRunnable = null
      connectionStatus = STATUS_DISCONNECTED
      connectedDeviceId = null
      connectedDeviceName = null
      connectedAtMs = null
      hasHeartRateService = false
      hasRscService = false
      notificationsEnabled = false
      batteryLevel = null
      reconnectAttempt = 0
      resetLatestSensorReadingsLocked()
      threadToQuit = bleThread
      bleThread = null
      bleHandler = null
    }
    closeActiveGattLocked()
    try {
      threadToQuit?.quitSafely()
    } catch (_: Throwable) {
      // Ignore
    }
  }

  companion object {
    private const val EVENT_DEVICE_FOUND = "onBleDeviceFound"
    private const val EVENT_SENSOR_DATA = "onBleSensorData"
    private const val EVENT_CONNECTION_STATE = "onBleConnectionState"

    private const val STATUS_DISCONNECTED = "disconnected"
    private const val STATUS_CONNECTING = "connecting"
    private const val STATUS_CONNECTED = "connected"
    private const val STATUS_RECONNECTING = "reconnecting"

    private const val DEFAULT_SCAN_TIMEOUT_MS = 12_000L
    private const val MIN_SCAN_TIMEOUT_MS = 3_000L
    private const val MAX_SCAN_TIMEOUT_MS = 60_000L
    private const val FALLBACK_SCAN_DELAY_MS = 2_500L
    private const val GATT_OP_TIMEOUT_MS = 4_000L
    private const val MAX_RECONNECT_ATTEMPTS = 10

    private val RECONNECT_BACKOFF_MS = longArrayOf(
      1_500L,
      3_000L,
      5_000L,
      8_000L,
      12_000L,
      15_000L,
    )

    private val HEART_RATE_SERVICE_UUID: UUID =
      UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb")
    private val HEART_RATE_MEASUREMENT_UUID: UUID =
      UUID.fromString("00002a37-0000-1000-8000-00805f9b34fb")
    private val RSC_SERVICE_UUID: UUID =
      UUID.fromString("00001814-0000-1000-8000-00805f9b34fb")
    private val RSC_MEASUREMENT_UUID: UUID =
      UUID.fromString("00002a53-0000-1000-8000-00805f9b34fb")
    private val BATTERY_SERVICE_UUID: UUID =
      UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb")
    private val BATTERY_LEVEL_UUID: UUID =
      UUID.fromString("00002a19-0000-1000-8000-00805f9b34fb")
    private val CCCD_UUID: UUID =
      UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

    private val KNOWN_SENSOR_NAME_KEYWORDS = listOf(
      "xiaomi",
      "redmi",
      "mi watch",
      "mi band",
      "smart band",
      "amazfit",
      "zepp",
      "polar",
      "garmin",
      "hrm",
      "coros",
      "wahoo",
      "tickr",
      "coospo",
      "magene",
      "suunto",
      "stryd",
      "zwift",
      "runpod",
      "footpod",
      "scosche",
      "whoop",
      "heart",
      "hr-",
      "hr ",
      "cadence",
      "rsc",
      "watch",
    )
  }
}
