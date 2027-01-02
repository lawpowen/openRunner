import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { computeHrZoneForBpm } from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import {
  clearSavedBleSensor,
  connectBleSensor,
  DISCONNECTED_BLE_STATE,
  disconnectBleSensor,
  EMPTY_BLE_SENSOR_SNAPSHOT,
  getBleConnectionState,
  getLatestBleSnapshot,
  isBleSensorsAvailable,
  isBleSensorsNativeSupported,
  loadSavedBleSensor,
  requestBlePermissions,
  saveSavedBleSensor,
  startBleScan,
  stopBleScan,
  subscribeBleConnectionState,
  subscribeBleDevices,
  subscribeBleSensorData,
  type BleConnectionState,
  type BleDiscoveredDevice,
  type BleSensorsAvailability,
  type BleSensorSnapshot,
  type SavedBleSensor,
} from '../../services/bleSensors';

export interface BleSensorsSectionProps {
  embedded?: boolean;
  hairlineColor?: string;
}

function rssiLabel(rssi: number): string {
  if (rssi >= -60) return '优';
  if (rssi >= -75) return '良';
  return '弱';
}

function rssiLabelEn(rssi: number): string {
  if (rssi >= -60) return 'Strong';
  if (rssi >= -75) return 'Good';
  return 'Weak';
}

export function BleSensorsSection({
  embedded = true,
  hairlineColor: hairlineProp,
}: BleSensorsSectionProps): React.ReactElement {
  const { profile, theme, locale } = useCoreApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const lineColor = hairlineProp ?? (isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border);
  const blockRadius = isZine || isChrono ? 6 : 10;
  const tagRadius = 6;

  const isAndroid = Platform.OS === 'android';
  const nativeSupported = isBleSensorsNativeSupported();

  const [expanded, setExpanded] = useState(false);
  const [availability, setAvailability] = useState<BleSensorsAvailability | null>(null);
  const [connState, setConnState] = useState<BleConnectionState>(DISCONNECTED_BLE_STATE);
  const [sensorSnap, setSensorSnap] = useState<BleSensorSnapshot>(EMPTY_BLE_SENSOR_SNAPSHOT);
  const [devices, setDevices] = useState<BleDiscoveredDevice[]>([]);
  const [savedSensor, setSavedSensor] = useState<SavedBleSensor | null>(null);
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'warning' | 'error'; text: string } | null>(null);
  const scanStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshAll = useCallback(async () => {
    const [avail, state, snap, saved] = await Promise.all([
      isBleSensorsAvailable(locale),
      getBleConnectionState(),
      getLatestBleSnapshot(),
      loadSavedBleSensor(),
    ]);
    setAvailability(avail);
    setConnState(state);
    setSensorSnap(snap);
    setSavedSensor(saved);
  }, [locale]);

  useEffect(() => {
    void refreshAll();
    const unsubState = subscribeBleConnectionState((next) => {
      setConnState(next);
      if (next.status === 'connected' || next.status === 'disconnected') {
        setBusyDeviceId(null);
      }
      if (next.status === 'connected' && next.deviceId && next.deviceName) {
        void saveSavedBleSensor({
          id: next.deviceId,
          name: next.deviceName,
          hasHeartRateService: next.hasHeartRateService,
          hasRscService: next.hasRscService,
        }).then(setSavedSensor);
      }
    });
    const unsubData = subscribeBleSensorData((next) => {
      setSensorSnap(next);
    });
    const unsubDev = subscribeBleDevices((dev) => {
      setDevices((prev) => {
        const idx = prev.findIndex((d) => d.id === dev.id);
        if (idx >= 0) {
          const updated = prev.slice();
          updated[idx] = dev;
          return updated.sort((a, b) => b.rssi - a.rssi);
        }
        return [...prev, dev].sort((a, b) => b.rssi - a.rssi);
      });
    });

    return () => {
      unsubState();
      unsubData();
      unsubDev();
      if (scanStopTimerRef.current) {
        clearTimeout(scanStopTimerRef.current);
        scanStopTimerRef.current = null;
      }
    };
  }, [refreshAll]);

  useEffect(() => {
    if (expanded) {
      void refreshAll();
    }
  }, [expanded, refreshAll]);

  const isConnected = connState.status === 'connected';
  const isConnecting = connState.status === 'connecting' || connState.status === 'reconnecting';
  const isScanning = connState.isScanning;

  const liveHrZone = useMemo(() => {
    if (!sensorSnap.hrBpm || sensorSnap.hrBpm <= 0) return null;
    return computeHrZoneForBpm(sensorSnap.hrBpm, profile.maxHr, profile.restingHr);
  }, [sensorSnap.hrBpm, profile.maxHr, profile.restingHr]);

  const zoneAccentColor = useMemo(() => {
    if (!liveHrZone) return colors.textSecondary;
    if (liveHrZone.zoneNumber <= 1) return colors.sky;
    if (liveHrZone.zoneNumber === 2) return colors.success;
    if (liveHrZone.zoneNumber === 3) return colors.accent;
    if (liveHrZone.zoneNumber === 4) return colors.warning;
    return colors.danger;
  }, [liveHrZone, colors]);

  const handleToggleScan = async (): Promise<void> => {
    setFeedback(null);
    if (!nativeSupported) {
      setFeedback({
        kind: 'info',
        text: isZh
          ? '蓝牙心率直连仅支持 Android 原生 APK 安装包。'
          : 'Direct BLE sensor streaming requires the native Android APK.',
      });
      return;
    }

    if (isScanning) {
      setScanBusy(true);
      try {
        await stopBleScan();
      } finally {
        setScanBusy(false);
      }
      return;
    }

    setScanBusy(true);
    try {
      const perms = await requestBlePermissions();
      if (!perms.granted) {
        setFeedback({
          kind: 'warning',
          text: isZh
            ? '需要授予「附近设备 / 蓝牙」权限后才能扫描心率设备。'
            : 'Grant Bluetooth / Nearby Devices permission to scan for sensors.',
        });
        return;
      }
      if (!perms.bluetoothEnabled) {
        setFeedback({
          kind: 'warning',
          text: isZh
            ? '请先开启手机蓝牙后再扫描心率广播。'
            : 'Turn on Bluetooth before scanning for heart rate sensors.',
        });
        return;
      }
      setDevices([]);
      const started = await startBleScan(12_000);
      if (!started) {
        setFeedback({
          kind: 'error',
          text: isZh ? '未能启动蓝牙扫描，请稍后重试。' : 'Failed to start BLE scan.',
        });
      }
      if (scanStopTimerRef.current) clearTimeout(scanStopTimerRef.current);
      scanStopTimerRef.current = setTimeout(() => {
        void getBleConnectionState().then(setConnState);
      }, 12_500);
    } finally {
      setScanBusy(false);
    }
  };

  const handleConnect = async (device: BleDiscoveredDevice | SavedBleSensor): Promise<void> => {
    setFeedback(null);
    setBusyDeviceId(device.id);
    try {
      const perms = await requestBlePermissions();
      if (!perms.granted) {
        setBusyDeviceId(null);
        setFeedback({
          kind: 'warning',
          text: isZh
            ? '请先授予蓝牙连接权限。'
            : 'Grant Bluetooth connect permission first.',
        });
        return;
      }
      if (isScanning) {
        await stopBleScan();
      }
      const ok = await connectBleSensor(device.id);
      if (ok) {
        const saved = await saveSavedBleSensor({
          id: device.id,
          name: device.name,
          hasHeartRateService: device.hasHeartRateService,
          hasRscService: device.hasRscService,
        });
        setSavedSensor(saved);
      } else {
        setBusyDeviceId(null);
        setFeedback({
          kind: 'error',
          text: isZh
            ? '连接失败，请确认手表已开启「心率广播」并靠近手机。'
            : 'Connection failed. Make sure HR Broadcast is active on your watch.',
        });
      }
    } catch (err) {
      setBusyDeviceId(null);
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDisconnect = async (): Promise<void> => {
    setFeedback(null);
    setBusyDeviceId(connState.deviceId ?? '__disconnect__');
    try {
      await disconnectBleSensor();
    } finally {
      setBusyDeviceId(null);
    }
  };

  const handleForgetSaved = async (): Promise<void> => {
    await clearSavedBleSensor();
    setSavedSensor(null);
    if (isConnected || isConnecting) {
      await disconnectBleSensor();
    }
  };

  const rightSummary = (() => {
    if (!isAndroid || !nativeSupported) {
      return isZh ? '仅 Android APK' : 'Android APK only';
    }
    if (isConnected) {
      if (sensorSnap.hrBpm && sensorSnap.hrBpm > 0) {
        return isZh ? `已连接 · ${sensorSnap.hrBpm} bpm` : `Live · ${sensorSnap.hrBpm} bpm`;
      }
      return isZh ? '已连接' : 'Connected';
    }
    if (isConnecting) {
      return isZh ? '连接中…' : 'Connecting…';
    }
    if (savedSensor) {
      return isZh ? '已保存设备' : 'Saved';
    }
    return isZh ? '未连接' : 'Disconnected';
  })();

  const statusColor = isConnected
    ? colors.success
    : isConnecting
      ? colors.accent
      : savedSensor && nativeSupported
        ? colors.textSecondary
        : colors.textMuted;

  const statusIcon: keyof typeof Ionicons.glyphMap = isConnected
    ? 'checkmark-circle'
    : isConnecting
      ? 'sync'
      : savedSensor && nativeSupported
        ? 'bluetooth'
        : 'bluetooth-outline';

  const statusMessage = (() => {
    if (!isAndroid || !nativeSupported) {
      return {
        icon: 'phone-portrait-outline' as const,
        color: colors.textMuted,
        label: isZh
          ? '蓝牙心率 (0x180D) 与步频 (0x1814) 直连仅在 Android APK 中可用；在 Web / iOS 端仍可在模拟器中预览实时心率与语音播报。'
          : 'Direct BLE HR (0x180D) & RSC (0x1814) streaming requires the Android APK. Use Simulator mode on Web/iOS to test live HR coaching.',
      };
    }
    if (isConnected) {
      return {
        icon: 'checkmark-circle-outline' as const,
        color: colors.success,
        label: isZh
          ? `已连接 ${connState.deviceName || savedSensor?.name || 'BLE 传感器'}${
              connState.batteryLevel !== null ? ` · 电量 ${connState.batteryLevel}%` : ''
            }`
          : `Connected to ${connState.deviceName || savedSensor?.name || 'BLE sensor'}${
              connState.batteryLevel !== null ? ` · ${connState.batteryLevel}%` : ''
            }`,
      };
    }
    if (isConnecting) {
      return {
        icon: 'sync-outline' as const,
        color: colors.accent,
        label: isZh
          ? `正在连接 ${connState.deviceName || savedSensor?.name || '设备'}…`
          : `Connecting to ${connState.deviceName || savedSensor?.name || 'sensor'}…`,
      };
    }
    if (availability?.reasonCode === 'bluetooth_off') {
      return {
        icon: 'alert-circle-outline' as const,
        color: colors.warning,
        label: isZh ? '手机蓝牙未开启，请打开蓝牙后扫描设备。' : 'Bluetooth is off. Turn it on to scan.',
      };
    }
    return {
      icon: 'bluetooth-outline' as const,
      color: colors.textSecondary,
      label: savedSensor
        ? isZh
          ? `已记住「${savedSensor.name}」，开跑时将自动尝试静默重连。`
          : `Saved "${savedSensor.name}". Auto-reconnects silently on run start.`
        : isZh
          ? '扫描并绑定心率广播手表、心率带或步频传感器。'
          : 'Scan and pair an HR broadcast watch, chest strap, or footpod.',
    };
  })();

  const content = (
    <View>
      <Pressable
        onPress={() => setExpanded((v) => !v)}
        style={({ pressed }) => [
          styles.triggerRow,
          embedded
            ? {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: lineColor,
              }
            : null,
          { opacity: pressed ? 0.72 : 1 },
        ]}
      >
        <View style={styles.rowLeft}>
          <Ionicons
            name="heart-outline"
            size={15}
            color={isConnected ? colors.success : colors.textSecondary}
          />
          <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
            {isZh ? '蓝牙心率 / 步频传感器' : 'BLE HR / Cadence Sensor'}
          </Text>
        </View>
        <View style={styles.rowRight}>
          <Ionicons name={statusIcon} size={13} color={statusColor} />
          <Text
            numberOfLines={1}
            style={[
              styles.rowValue,
              {
                color: expanded ? colors.accent : statusColor,
                fontFamily: typography.mono.fontFamily,
              },
            ]}
          >
            {rightSummary}
          </Text>
          <Ionicons
            name={expanded ? 'chevron-up' : 'chevron-down'}
            size={14}
            color={colors.textMuted}
          />
        </View>
      </Pressable>

      {expanded ? (
        <View
          style={[
            styles.drawer,
            {
              backgroundColor: colors.surfaceMuted,
              borderTopColor: lineColor,
            },
          ]}
        >
          {/* Status Line */}
          <View style={styles.statusRow}>
            <Ionicons name={statusMessage.icon} size={15} color={statusMessage.color} />
            <Text style={[styles.statusText, { color: statusMessage.color }]}>
              {statusMessage.label}
            </Text>
          </View>

          {/* Live BPM + Z1-Z5 + SPM Preview Strip (when connected) */}
          {isConnected ? (
            <View
              style={[
                styles.livePreviewWell,
                {
                  backgroundColor: colors.surface,
                  borderRadius: blockRadius,
                },
              ]}
            >
              <View style={styles.liveMetricCol}>
                <Text style={[styles.liveMetricLabel, { color: colors.textMuted }]}>
                  {isZh ? '实时心率' : 'LIVE HR'}
                </Text>
                <View style={styles.liveMetricValueRow}>
                  <Text
                    style={[
                      styles.liveMetricValue,
                      { color: colors.textPrimary, fontFamily: typography.mono.fontFamily },
                    ]}
                  >
                    {sensorSnap.hrBpm && sensorSnap.hrBpm > 0 ? sensorSnap.hrBpm : '--'}
                  </Text>
                  <Text style={[styles.liveMetricUnit, { color: colors.textMuted }]}>bpm</Text>
                  {liveHrZone ? (
                    <View
                      style={[
                        styles.zoneBadge,
                        {
                          backgroundColor: colors.surfaceMuted,
                          borderRadius: tagRadius,
                        },
                      ]}
                    >
                      <Text style={[styles.zoneBadgeText, { color: zoneAccentColor }]}>
                        {liveHrZone.zone} · {isZh ? liveHrZone.labelZh : liveHrZone.labelEn}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>

              <View style={[styles.liveDivider, { backgroundColor: lineColor }]} />

              <View style={styles.liveMetricColRight}>
                <Text style={[styles.liveMetricLabel, { color: colors.textMuted }]}>
                  {isZh ? '步频 (RSC)' : 'CADENCE'}
                </Text>
                <View style={styles.liveMetricValueRow}>
                  <Text
                    style={[
                      styles.liveMetricValue,
                      { color: colors.textPrimary, fontFamily: typography.mono.fontFamily },
                    ]}
                  >
                    {sensorSnap.cadenceSpm && sensorSnap.cadenceSpm > 0
                      ? sensorSnap.cadenceSpm
                      : '--'}
                  </Text>
                  <Text style={[styles.liveMetricUnit, { color: colors.textMuted }]}>spm</Text>
                </View>
              </View>
            </View>
          ) : null}

          {/* Primary Action Row (Android Native) */}
          {isAndroid && nativeSupported ? (
            <View style={styles.actionRow}>
              <Pressable
                onPress={() => {
                  void handleToggleScan();
                }}
                disabled={scanBusy}
                style={({ pressed }) => [
                  styles.actionBtn,
                  {
                    backgroundColor: isScanning ? colors.surface : colors.accent,
                    borderRadius: blockRadius,
                    opacity: pressed || scanBusy ? 0.72 : 1,
                  },
                ]}
              >
                {scanBusy ? (
                  <ActivityIndicator
                    size="small"
                    color={isScanning ? colors.accent : colors.accentText}
                  />
                ) : (
                  <>
                    <Ionicons
                      name={isScanning ? 'stop-circle-outline' : 'search-outline'}
                      size={15}
                      color={isScanning ? colors.textPrimary : colors.accentText}
                    />
                    <Text
                      style={[
                        styles.actionBtnText,
                        { color: isScanning ? colors.textPrimary : colors.accentText },
                      ]}
                    >
                      {isScanning
                        ? isZh
                          ? '停止扫描'
                          : 'Stop Scan'
                        : isZh
                          ? '扫描设备'
                          : 'Scan Devices'}
                    </Text>
                  </>
                )}
              </Pressable>

              {isConnected || isConnecting ? (
                <Pressable
                  onPress={() => {
                    void handleDisconnect();
                  }}
                  style={({ pressed }) => [
                    styles.actionBtnSecondary,
                    {
                      backgroundColor: colors.surface,
                      borderRadius: blockRadius,
                      opacity: pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  <Ionicons name="close-circle-outline" size={15} color={colors.danger} />
                  <Text style={[styles.actionBtnText, { color: colors.danger }]}>
                    {isZh ? '断开' : 'Disconnect'}
                  </Text>
                </Pressable>
              ) : savedSensor ? (
                <Pressable
                  onPress={() => {
                    void handleConnect(savedSensor);
                  }}
                  disabled={busyDeviceId === savedSensor.id}
                  style={({ pressed }) => [
                    styles.actionBtnSecondary,
                    {
                      backgroundColor: colors.surface,
                      borderRadius: blockRadius,
                      opacity: pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  {busyDeviceId === savedSensor.id ? (
                    <ActivityIndicator size="small" color={colors.accent} />
                  ) : (
                    <>
                      <Ionicons name="link-outline" size={15} color={colors.accent} />
                      <Text style={[styles.actionBtnText, { color: colors.accent }]}>
                        {isZh ? '重连' : 'Reconnect'}
                      </Text>
                    </>
                  )}
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* Discovered Devices List */}
          {devices.length > 0 ? (
            <View
              style={[
                styles.deviceListWell,
                {
                  backgroundColor: colors.surface,
                  borderRadius: blockRadius,
                },
              ]}
            >
              {devices.map((dev, index) => {
                const isThisConnected = isConnected && connState.deviceId === dev.id;
                const isThisBusy = busyDeviceId === dev.id;
                return (
                  <Pressable
                    key={dev.id}
                    onPress={() => {
                      if (isThisConnected) {
                        void handleDisconnect();
                      } else {
                        void handleConnect(dev);
                      }
                    }}
                    style={({ pressed }) => [
                      styles.deviceRow,
                      index > 0
                        ? {
                            borderTopWidth: StyleSheet.hairlineWidth,
                            borderTopColor: lineColor,
                          }
                        : null,
                      { opacity: pressed ? 0.72 : 1 },
                    ]}
                  >
                    <View style={styles.deviceInfoCol}>
                      <Text
                        numberOfLines={1}
                        style={[styles.deviceName, { color: colors.textPrimary }]}
                      >
                        {dev.name}
                      </Text>
                      <View style={styles.badgeRow}>
                        {dev.hasHeartRateService ? (
                          <View
                            style={[
                              styles.serviceBadge,
                              { backgroundColor: colors.surfaceMuted, borderRadius: tagRadius },
                            ]}
                          >
                            <Text style={[styles.serviceBadgeText, { color: colors.danger }]}>
                              HR
                            </Text>
                          </View>
                        ) : null}
                        {dev.hasRscService ? (
                          <View
                            style={[
                              styles.serviceBadge,
                              { backgroundColor: colors.surfaceMuted, borderRadius: tagRadius },
                            ]}
                          >
                            <Text style={[styles.serviceBadgeText, { color: colors.accent }]}>
                              {isZh ? '步频' : 'RSC'}
                            </Text>
                          </View>
                        ) : null}
                        <Text
                          style={[
                            styles.rssiText,
                            { color: colors.textMuted, fontFamily: typography.mono.fontFamily },
                          ]}
                        >
                          {isZh ? rssiLabel(dev.rssi) : rssiLabelEn(dev.rssi)} ({dev.rssi} dBm)
                        </Text>
                      </View>
                    </View>
                    {isThisBusy ? (
                      <ActivityIndicator size="small" color={colors.accent} />
                    ) : (
                      <Text
                        style={[
                          styles.deviceActionText,
                          {
                            color: isThisConnected ? colors.success : colors.accent,
                          },
                        ]}
                      >
                        {isThisConnected
                          ? isZh
                            ? '已连接'
                            : 'Connected'
                          : isZh
                            ? '连接'
                            : 'Connect'}
                      </Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          ) : isScanning ? (
            <View style={styles.scanningHintRow}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text style={[styles.scanningHintText, { color: colors.textSecondary }]}>
                {isZh
                  ? '正在搜索附近的心率广播与步频传感器…'
                  : 'Scanning for nearby HR broadcast & RSC sensors…'}
              </Text>
            </View>
          ) : null}

          {/* Forget saved device link */}
          {savedSensor && nativeSupported ? (
            <Pressable
              onPress={() => {
                void handleForgetSaved();
              }}
              hitSlop={8}
              style={styles.forgetLink}
            >
              <Ionicons name="trash-outline" size={13} color={colors.textMuted} />
              <Text style={[styles.forgetLinkText, { color: colors.textMuted }]}>
                {isZh
                  ? `清除已保存设备 (${savedSensor.name})`
                  : `Forget saved sensor (${savedSensor.name})`}
              </Text>
            </Pressable>
          ) : null}

          {/* Feedback banner */}
          {feedback ? (
            <View
              style={[
                styles.feedbackWell,
                {
                  backgroundColor: colors.surface,
                  borderRadius: blockRadius,
                },
              ]}
            >
              <Ionicons
                name={
                  feedback.kind === 'error'
                    ? 'close-circle-outline'
                    : feedback.kind === 'warning'
                      ? 'alert-circle-outline'
                      : 'information-circle-outline'
                }
                size={14}
                color={
                  feedback.kind === 'error'
                    ? colors.danger
                    : feedback.kind === 'warning'
                      ? colors.warning
                      : colors.textSecondary
                }
              />
              <Text
                style={[
                  styles.feedbackText,
                  {
                    color: feedback.kind === 'error' ? colors.danger : colors.textPrimary,
                  },
                ]}
              >
                {feedback.text}
              </Text>
            </View>
          ) : null}

          {/* Concise 2-line Xiaomi Watch tip */}
          <View
            style={[
              styles.tipWell,
              {
                backgroundColor: colors.surface,
                borderRadius: blockRadius,
              },
            ]}
          >
            <Ionicons name="watch-outline" size={14} color={colors.textSecondary} />
            <Text style={[styles.tipText, { color: colors.textMuted }]}>
              {isZh
                ? '小米手表/手环：运动设置中开启「心率广播」即可在开跑时直连播报'
                : 'Xiaomi Watch / Band: enable "HR Broadcast" in workout settings to stream live BPM on run start.'}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );

  if (!embedded) {
    return (
      <View style={surface.cardStyle}>
        <View
          style={{
            borderRadius: Math.max(0, surface.cardRadius - surface.cardBorderWidth),
            overflow: 'hidden',
          }}
        >
          {content}
        </View>
      </View>
    );
  }

  return content;
}

const styles = StyleSheet.create({
  triggerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  rowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  rowLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    flexShrink: 1,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  rowValue: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  drawer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  statusText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  livePreviewWell: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 12,
  },
  liveMetricCol: {
    flex: 1.4,
    gap: 4,
  },
  liveMetricColRight: {
    flex: 0.9,
    gap: 4,
  },
  liveMetricLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
  liveMetricValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: 4,
  },
  liveMetricValue: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  liveMetricUnit: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
  },
  zoneBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginLeft: 2,
  },
  zoneBadgeText: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '700',
  },
  liveDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    height: 40,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  actionBtnSecondary: {
    height: 40,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  actionBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  deviceListWell: {
    overflow: 'hidden',
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 12,
  },
  deviceInfoCol: {
    flex: 1,
    gap: 4,
    minWidth: 0,
  },
  deviceName: {
    fontSize: 12.5,
    lineHeight: 16,
    fontWeight: '600',
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  serviceBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  serviceBadgeText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
  },
  rssiText: {
    fontSize: 10.5,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  deviceActionText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  scanningHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  scanningHintText: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  forgetLink: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingVertical: 2,
  },
  forgetLinkText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
  },
  feedbackWell: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
  },
  feedbackText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16,
  },
  tipWell: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
  },
  tipText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16,
  },
});
