import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useApp } from '../../store/AppContext';
import { ToggleSwitch } from '../common/ToggleSwitch';
import {
  getHealthConnectAvailability,
  getHealthConnectGrantedPermissions,
  isHealthConnectNativeSupported,
  openHealthConnectSettings,
  requestHealthConnectPermissions,
  type HealthConnectAvailability,
  type HealthConnectPermissionsState,
} from '../../services/healthConnect';
import {
  getHealthConnectSyncMeta,
  runHealthConnectSync,
  saveHealthConnectSyncMeta,
  type HealthConnectSyncMeta,
} from '../../services/healthConnectSyncRunner';

export interface HealthConnectSectionProps {
  embedded?: boolean;
  hairlineColor?: string;
}

type BusyAction = 'auth' | 'sync' | 'settings' | null;

interface FeedbackBanner {
  kind: 'success' | 'warning' | 'error';
  text: string;
}

function formatSyncTime(iso?: string): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const min = String(dt.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

export function HealthConnectSection({
  embedded = true,
  hairlineColor: hairlineProp,
}: HealthConnectSectionProps): React.ReactElement {
  const {
    activities,
    profile,
    prs,
    shoes,
    activePlan,
    saveActivity,
    updateWorkoutStatus,
    upsertPr,
    theme,
    locale,
  } = useApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const lineColor = hairlineProp ?? (isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border);
  const blockRadius = isZine || isChrono ? 6 : 10;

  const isAndroid = Platform.OS === 'android';
  const nativeSupported = isHealthConnectNativeSupported();

  const [expanded, setExpanded] = useState(false);
  const [availability, setAvailability] = useState<HealthConnectAvailability | null>(null);
  const [permissions, setPermissions] = useState<HealthConnectPermissionsState | null>(null);
  const [meta, setMeta] = useState<HealthConnectSyncMeta>({ autoBackfillEnabled: true });
  const [busy, setBusy] = useState<BusyAction>(null);
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);

  const refreshStatus = useCallback(async () => {
    const storedMeta = await getHealthConnectSyncMeta();
    setMeta(storedMeta);
    if (!nativeSupported) {
      setAvailability({ available: false, status: 'unavailable', sdkStatus: 0 });
      setPermissions({ allGranted: false, granted: [], missing: [] });
      return;
    }
    const avail = await getHealthConnectAvailability();
    setAvailability(avail);
    if (avail.available) {
      const perms = await getHealthConnectGrantedPermissions();
      setPermissions(perms);
    } else {
      setPermissions({ allGranted: false, granted: [], missing: [] });
    }
  }, [nativeSupported]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (expanded) {
      void refreshStatus();
    }
  }, [expanded, refreshStatus]);

  const isReady = Boolean(
    availability?.available &&
      permissions &&
      (permissions.allGranted || permissions.granted.length > 0),
  );
  const needsPermission = Boolean(
    availability?.available &&
      (!permissions || (!permissions.allGranted && permissions.granted.length === 0)),
  );
  const needsUpdate = availability?.status === 'provider_update_required';

  const handleToggleAutoBackfill = async (): Promise<void> => {
    const updated = await saveHealthConnectSyncMeta({
      autoBackfillEnabled: !meta.autoBackfillEnabled,
    });
    setMeta(updated);
  };

  const handleAuthorize = async (): Promise<void> => {
    setFeedback(null);
    setBusy('auth');
    try {
      const nextPerms = await requestHealthConnectPermissions();
      setPermissions(nextPerms);
      if (nextPerms.allGranted) {
        setFeedback({
          kind: 'success',
          text: isZh ? 'Health Connect 权限已全部授予' : 'Health Connect access granted',
        });
      } else if (nextPerms.granted.length > 0) {
        setFeedback({
          kind: 'warning',
          text: isZh
            ? `已授予 ${nextPerms.granted.length} 项权限，建议在设置中补全心率与运动权限`
            : `Granted ${nextPerms.granted.length} permissions; enable all HR & workout reads in settings`,
        });
      } else {
        setFeedback({
          kind: 'warning',
          text: isZh
            ? '未完成授权，请在系统弹窗或 Health Connect 设置中允许读取'
            : 'Access not granted. Allow read permissions in Health Connect settings.',
        });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(null);
    }
  };

  const handleSyncNow = async (): Promise<void> => {
    setFeedback(null);
    setBusy('sync');
    try {
      const result = await runHealthConnectSync({
        days: 14,
        requestPermissionsIfMissing: true,
        silent: false,
        locale,
        callbacks: {
          getState: async () => ({
            activities,
            profile,
            prs,
            shoes,
            activePlan,
          }),
          saveActivity,
          updateWorkoutStatus,
          upsertPr,
        },
      });
      await refreshStatus();
      setFeedback({
        kind: result.ok ? 'success' : result.skipped ? 'warning' : 'error',
        text: result.summary,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(null);
    }
  };

  const handleOpenSettings = async (): Promise<void> => {
    setBusy('settings');
    try {
      const opened = await openHealthConnectSettings();
      if (!opened) {
        setFeedback({
          kind: 'warning',
          text: isZh
            ? '未能直接拉起 Health Connect 设置，请在系统设置中搜索「Health Connect」'
            : 'Unable to open Health Connect settings automatically.',
        });
      }
    } finally {
      setBusy(null);
    }
  };

  const rightSummary = (() => {
    if (!isAndroid || !nativeSupported) {
      return isZh ? '仅 Android' : 'Android only';
    }
    if (needsUpdate) {
      return isZh ? '需更新' : 'Update';
    }
    if (isReady) {
      return isZh ? '已就绪' : 'Ready';
    }
    if (needsPermission) {
      return isZh ? '待授权' : 'Needs access';
    }
    return isZh ? '不可用' : 'Unavailable';
  })();

  const statusMeta = (() => {
    if (!isAndroid || !nativeSupported) {
      return {
        icon: 'phone-portrait-outline' as const,
        color: colors.textMuted,
        label: isZh
          ? 'Health Connect 仅在 Android 端原生可用（Web / iOS 请使用 .fit/.tcx/.gpx 导入）'
          : 'Available natively on Android only (use .fit/.tcx/.gpx import on Web / iOS)',
      };
    }
    if (needsUpdate) {
      return {
        icon: 'alert-circle-outline' as const,
        color: colors.warning,
        label: isZh
          ? '需要更新系统 Health Connect 组件后再启用同步'
          : 'Update Health Connect provider before enabling sync',
      };
    }
    if (isReady) {
      return {
        icon: 'checkmark-circle-outline' as const,
        color: colors.success,
        label: isZh
          ? `已授权 ${permissions?.granted.length ?? 0} 项读取权限 · 可自动回填手表心率`
          : `Ready · ${permissions?.granted.length ?? 0} read permissions granted`,
      };
    }
    if (needsPermission) {
      return {
        icon: 'alert-circle-outline' as const,
        color: colors.warning,
        label: isZh
          ? '需要授权读取心率、步频与跑步记录'
          : 'Permission required to read HR, cadence, and running sessions',
      };
    }
    return {
      icon: 'close-circle-outline' as const,
      color: colors.textMuted,
      label: isZh
        ? '当前设备暂不支持 Health Connect'
        : 'Health Connect is unavailable on this device',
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
        <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
          {isZh ? 'Health Connect 手表心率' : 'Health Connect'}
        </Text>
        <View style={styles.rowRight}>
          <Ionicons
            name={
              isReady
                ? 'checkmark-circle'
                : needsPermission || needsUpdate
                  ? 'alert-circle'
                  : 'ellipse-outline'
            }
            size={13}
            color={
              isReady
                ? colors.success
                : needsPermission || needsUpdate
                  ? colors.warning
                  : colors.textMuted
            }
          />
          <Text
            style={[
              styles.rowValue,
              {
                color: expanded
                  ? colors.accent
                  : isReady
                    ? colors.success
                    : needsPermission || needsUpdate
                      ? colors.warning
                      : colors.textMuted,
              },
            ]}
          >
            {rightSummary} {expanded ? '▾' : '▸'}
          </Text>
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
          {/* Explicit Status Line (icon + label) */}
          <View style={styles.statusRow}>
            <Ionicons name={statusMeta.icon} size={15} color={statusMeta.color} />
            <Text style={[styles.statusText, { color: statusMeta.color }]}>
              {statusMeta.label}
            </Text>
          </View>

          {/* Auto-Sync Watch HR Toggle */}
          <Pressable
            onPress={() => {
              void handleToggleAutoBackfill();
            }}
            accessibilityRole="switch"
            accessibilityState={{ checked: meta.autoBackfillEnabled }}
            style={({ pressed }) => [
              styles.toggleRow,
              { opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <View style={styles.toggleLabelCol}>
              <Text style={[styles.toggleLabel, { color: colors.textPrimary }]}>
                {isZh ? '自动同步手表心率' : 'Auto-sync watch HR'}
              </Text>
              <Text style={[styles.toggleSub, { color: colors.textMuted }]}>
                {isZh
                  ? '回到前台时静默回填近 14 天缺心率跑步'
                  : 'Silently backfill missing HR on app foreground (14d)'}
              </Text>
            </View>
            <ToggleSwitch interactive={false} value={meta.autoBackfillEnabled} />
          </Pressable>

          {/* Action Buttons on Android */}
          {isAndroid && nativeSupported ? (
            <View style={styles.actionBlock}>
              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => {
                    void handleAuthorize();
                  }}
                  disabled={busy !== null}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      backgroundColor: isReady ? colors.surface : colors.accent,
                      borderRadius: blockRadius,
                      opacity: pressed || busy !== null ? 0.7 : 1,
                    },
                  ]}
                >
                  {busy === 'auth' ? (
                    <ActivityIndicator
                      size="small"
                      color={isReady ? colors.accent : colors.accentText}
                    />
                  ) : (
                    <>
                      <Ionicons
                        name={isReady ? 'shield-checkmark-outline' : 'key-outline'}
                        size={14}
                        color={isReady ? colors.textPrimary : colors.accentText}
                      />
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.actionBtnText,
                          { color: isReady ? colors.textPrimary : colors.accentText },
                        ]}
                      >
                        {isZh ? '授权 Health Connect' : 'Grant Access'}
                      </Text>
                    </>
                  )}
                </Pressable>

                <Pressable
                  onPress={() => {
                    void handleSyncNow();
                  }}
                  disabled={busy !== null}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      backgroundColor: isReady ? colors.accent : colors.surface,
                      borderRadius: blockRadius,
                      opacity: pressed || busy !== null ? 0.7 : 1,
                    },
                  ]}
                >
                  {busy === 'sync' ? (
                    <ActivityIndicator
                      size="small"
                      color={isReady ? colors.accentText : colors.accent}
                    />
                  ) : (
                    <>
                      <Ionicons
                        name="sync-outline"
                        size={14}
                        color={isReady ? colors.accentText : colors.textPrimary}
                      />
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.actionBtnText,
                          { color: isReady ? colors.accentText : colors.textPrimary },
                        ]}
                      >
                        {isZh ? '立即同步心率与运动' : 'Sync HR & Runs'}
                      </Text>
                    </>
                  )}
                </Pressable>
              </View>

              <Pressable
                onPress={() => {
                  void handleOpenSettings();
                }}
                disabled={busy !== null}
                style={({ pressed }) => [
                  styles.settingsLinkRow,
                  { opacity: pressed ? 0.65 : 1 },
                ]}
              >
                <Ionicons name="settings-outline" size={13} color={colors.accent} />
                <Text style={[styles.settingsLinkText, { color: colors.accent }]}>
                  {isZh ? '打开 Health Connect 设置' : 'Open Health Connect settings'}
                </Text>
                <Ionicons name="chevron-forward" size={13} color={colors.accent} />
              </Pressable>
            </View>
          ) : null}

          {/* Concise Mi Fitness Setup Checklist (borderless tinted well) */}
          <View
            style={[
              styles.checklistWell,
              {
                backgroundColor: colors.surface,
                borderRadius: blockRadius,
              },
            ]}
          >
            <View style={styles.checklistTitleRow}>
              <Ionicons name="watch-outline" size={14} color={colors.textSecondary} />
              <Text style={[styles.checklistTitle, { color: colors.textSecondary }]}>
                {isZh ? '小米运动健康同步指引' : 'Mi Fitness Checklist'}
              </Text>
            </View>
            <Text style={[styles.checklistBody, { color: colors.textMuted }]}>
              {isZh
                ? '在小米运动健康 -> 第三方数据 -> 开启 Health Connect 心率与运动同步'
                : 'In Mi Fitness -> Third-party data -> enable Health Connect heart rate & workout sync'}
            </Text>
          </View>

          {/* Last Sync Summary Banner */}
          {feedback || meta.lastSummary ? (
            <View
              style={[
                styles.summaryWell,
                {
                  backgroundColor:
                    feedback?.kind === 'error'
                      ? colors.dangerSoft
                      : feedback?.kind === 'warning'
                        ? colors.surface
                        : colors.surface,
                  borderRadius: blockRadius,
                },
              ]}
            >
              <Ionicons
                name={
                  feedback?.kind === 'error'
                    ? 'close-circle-outline'
                    : feedback?.kind === 'warning'
                      ? 'alert-circle-outline'
                      : 'checkmark-circle-outline'
                }
                size={14}
                color={
                  feedback?.kind === 'error'
                    ? colors.danger
                    : feedback?.kind === 'warning'
                      ? colors.warning
                      : colors.success
                }
              />
              <View style={{ flex: 1, gap: 2 }}>
                <Text
                  style={[
                    styles.summaryText,
                    {
                      color:
                        feedback?.kind === 'error'
                          ? colors.danger
                          : colors.textPrimary,
                    },
                  ]}
                >
                  {feedback?.text ?? meta.lastSummary}
                </Text>
                {meta.lastSyncAt ? (
                  <Text
                    style={[
                      styles.summaryTime,
                      {
                        color: colors.textMuted,
                        fontFamily: typography.mono.fontFamily,
                      },
                    ]}
                  >
                    {isZh ? '上次同步 ' : 'Last sync '}
                    {formatSyncTime(meta.lastSyncAt)}
                  </Text>
                ) : null}
              </View>
            </View>
          ) : null}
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
  rowLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    flex: 1,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowValue: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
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
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  toggleLabelCol: {
    flex: 1,
    gap: 2,
  },
  toggleLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  toggleSub: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '400',
  },
  actionBlock: {
    gap: 8,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    height: 38,
    paddingHorizontal: 10,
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
  settingsLinkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    paddingVertical: 2,
  },
  settingsLinkText: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: '600',
  },
  checklistWell: {
    padding: 12,
    gap: 4,
  },
  checklistTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  checklistTitle: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  checklistBody: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: '400',
  },
  summaryWell: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
  },
  summaryText: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: '500',
  },
  summaryTime: {
    fontSize: 10.5,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
});
