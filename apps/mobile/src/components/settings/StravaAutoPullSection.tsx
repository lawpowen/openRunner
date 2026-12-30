import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useApp } from '../../store/AppContext';
import { ToggleSwitch } from '../common/ToggleSwitch';
import {
  clearStravaCredentials,
  hasOAuthRefreshCredentials,
  hasStravaCredentials,
  loadStravaConfig,
  runStravaAutoPull,
  saveStravaConfig,
  testStravaConnection,
  type StravaAuthMode,
  type StravaConfig,
  type StravaPullResult,
} from '../../services/stravaClient';

export interface StravaAutoPullSectionProps {
  embedded?: boolean;
  hairlineColor?: string;
  onPullNow?: () => Promise<StravaPullResult | void> | StravaPullResult | void;
  syncing?: boolean;
  statusText?: string;
}

type BusyAction = 'test' | 'pull' | 'clear' | null;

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

export function StravaAutoPullSection({
  embedded = true,
  hairlineColor: hairlineProp,
  onPullNow,
  syncing = false,
  statusText,
}: StravaAutoPullSectionProps): React.ReactElement {
  const { activities, profile, saveActivity, theme, locale } = useApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const lineColor = hairlineProp ?? (isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border);
  const blockRadius = isZine || isChrono ? 6 : 10;
  const innerThumbRadius = Math.max(4, blockRadius - 3);

  const [expanded, setExpanded] = useState(false);
  const [config, setConfig] = useState<StravaConfig>({
    mode: 'oauth',
    autoPullEnabled: true,
  });
  const [mode, setMode] = useState<StravaAuthMode>('oauth');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [showSecrets, setShowSecrets] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);

  const hydrateFromStorage = useCallback(async () => {
    const stored = await loadStravaConfig();
    setConfig(stored);
    setMode(stored.mode);
    setClientId(stored.clientId ?? '');
    setClientSecret(stored.clientSecret ?? '');
    setRefreshToken(stored.refreshToken ?? '');
    setAccessToken(stored.accessToken ?? '');
  }, []);

  useEffect(() => {
    void hydrateFromStorage();
  }, [hydrateFromStorage]);

  useEffect(() => {
    if (expanded) {
      void loadStravaConfig().then((stored) => {
        setConfig(stored);
      });
    }
  }, [expanded]);

  const isConfigured = hasStravaCredentials(config);
  const isConnected = Boolean(isConfigured && config.athleteName);
  const isPulling = busy === 'pull' || syncing;

  const persistCurrentInputs = async (): Promise<StravaConfig> => {
    const oauthChanged =
      mode === 'oauth' &&
      (clientId.trim() !== (config.clientId ?? '') ||
        clientSecret.trim() !== (config.clientSecret ?? '') ||
        refreshToken.trim() !== (config.refreshToken ?? ''));
    const tokenChanged =
      mode === 'token' && accessToken.trim() !== (config.accessToken ?? '');
    const saved = await saveStravaConfig({
      mode,
      clientId,
      clientSecret,
      refreshToken,
      accessToken: oauthChanged ? '' : accessToken,
      expiresAt: oauthChanged || tokenChanged ? undefined : config.expiresAt,
      autoPullEnabled: config.autoPullEnabled,
    });
    setConfig(saved);
    return saved;
  };

  const handleToggleAutoPull = async (): Promise<void> => {
    const saved = await saveStravaConfig({
      autoPullEnabled: !config.autoPullEnabled,
    });
    setConfig(saved);
  };

  const handleSaveAndTest = async (): Promise<void> => {
    setFeedback(null);
    setConfirmClear(false);
    setBusy('test');
    try {
      const saved = await persistCurrentInputs();
      if (mode === 'oauth' && !hasOAuthRefreshCredentials(saved)) {
        setFeedback({
          kind: 'warning',
          text: isZh
            ? '请完整填写 Client ID、Client Secret 和 Refresh Token。'
            : 'Please fill in Client ID, Client Secret, and Refresh Token.',
        });
        return;
      }
      if (mode === 'token' && !saved.accessToken) {
        setFeedback({
          kind: 'warning',
          text: isZh
            ? '请先粘贴包含 activity:read_all 权限的 Access Token。'
            : 'Please paste an Access Token with activity:read_all scope.',
        });
        return;
      }

      const result = await testStravaConnection(undefined, locale);
      const latest = await loadStravaConfig();
      setConfig(latest);
      setFeedback({
        kind: result.ok ? 'success' : result.corsBlocked ? 'warning' : 'error',
        text: result.message,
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

  const handlePullNow = async (): Promise<void> => {
    setFeedback(null);
    setConfirmClear(false);
    setBusy('pull');
    try {
      await persistCurrentInputs();
      let result: StravaPullResult | void;
      if (onPullNow) {
        result = await onPullNow();
      } else {
        result = await runStravaAutoPull({
          existingActivities: activities,
          athleteProfile: profile,
          daysBack: 14,
          locale,
          silent: false,
          onImportActivities: async (items) => {
            for (const item of items) {
              await saveActivity(item);
            }
          },
          onUpdateActivity: async (updated) => {
            await saveActivity(updated);
          },
        });
      }
      const latest = await loadStravaConfig();
      setConfig(latest);
      if (result) {
        setFeedback({
          kind: result.ok
            ? 'success'
            : result.corsBlocked || result.skipped
              ? 'warning'
              : 'error',
          text: result.summary,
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

  const handleClearCredentials = async (): Promise<void> => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setBusy('clear');
    setFeedback(null);
    try {
      const cleared = await clearStravaCredentials();
      setConfig(cleared);
      setMode('oauth');
      setClientId('');
      setClientSecret('');
      setRefreshToken('');
      setAccessToken('');
      setConfirmClear(false);
      setFeedback({
        kind: 'success',
        text: isZh ? '已清除本机 Strava 凭据' : 'Local Strava credentials cleared',
      });
    } finally {
      setBusy(null);
    }
  };

  const rightSummary =
    statusText ??
    (isPulling
      ? isZh
        ? '拉取中…'
        : 'Pulling…'
      : isConnected
        ? isZh
          ? '已连接'
          : 'Connected'
        : isConfigured
          ? isZh
            ? '已配置'
            : 'Saved'
          : isZh
            ? '未配置'
            : 'Not set');

  const statusColor = isConnected
    ? colors.success
    : isConfigured
      ? colors.warning
      : colors.textMuted;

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
            name="flame-outline"
            size={15}
            color={isConnected ? colors.accent : colors.textSecondary}
          />
          <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
            {isZh ? 'Strava 自动拉取' : 'Strava Auto-Pull'}
          </Text>
        </View>
        <View style={styles.rowRight}>
          <Ionicons
            name={
              isConnected
                ? 'checkmark-circle'
                : isConfigured
                  ? 'alert-circle'
                  : 'ellipse-outline'
            }
            size={13}
            color={statusColor}
          />
          <Text
            style={[
              styles.rowValue,
              {
                color: expanded ? colors.accent : statusColor,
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
          {/* Auto-pull ToggleSwitch */}
          <Pressable
            onPress={() => {
              void handleToggleAutoPull();
            }}
            accessibilityRole="switch"
            accessibilityState={{ checked: config.autoPullEnabled }}
            style={({ pressed }) => [
              styles.toggleRow,
              { opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <View style={styles.toggleLabelCol}>
              <Text style={[styles.toggleLabel, { color: colors.textPrimary }]}>
                {isZh ? '启动时自动拉取跑步' : 'Auto-pull runs on launch'}
              </Text>
              <Text style={[styles.toggleSub, { color: colors.textMuted }]}>
                {config.athleteName
                  ? isZh
                    ? `账号：${config.athleteName} · 仅只读拉取近 14 天`
                    : `Athlete: ${config.athleteName} · read-only (14d)`
                  : isZh
                    ? '回到前台时静默拉取（仅限本机安全存储）'
                    : 'Silently pulls on foreground (local secure store only)'}
              </Text>
            </View>
            <ToggleSwitch interactive={false} value={config.autoPullEnabled} />
          </Pressable>

          {/* Segmented Mode Switch */}
          <View
            style={[
              styles.segmentedTrack,
              {
                backgroundColor: colors.surface,
                borderRadius: blockRadius,
              },
            ]}
          >
            {(
              [
                {
                  id: 'oauth' as const,
                  label: isZh ? '自动续期 (推荐)' : 'Auto-Refresh',
                },
                {
                  id: 'token' as const,
                  label: isZh ? '临时 Token' : 'Quick Token',
                },
              ] as const
            ).map((opt) => {
              const active = mode === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    setMode(opt.id);
                    setFeedback(null);
                  }}
                  style={[
                    styles.segmentedTab,
                    {
                      borderRadius: innerThumbRadius,
                      backgroundColor: active ? colors.accent : 'transparent',
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.segmentedLabel,
                      {
                        color: active ? colors.accentText : colors.textSecondary,
                        fontWeight: active ? '600' : '500',
                      },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Credential Inputs */}
          <View style={styles.fieldsWrap}>
            <View style={styles.fieldsHeaderRow}>
              <Text style={[styles.sectionMicroLabel, { color: colors.textSecondary }]}>
                {mode === 'oauth'
                  ? isZh
                    ? 'BYO API 凭据（自动续期）'
                    : 'BYO API Credentials'
                  : isZh
                    ? '只读访问令牌'
                    : 'Read-Only Access Token'}
              </Text>
              <View style={styles.headerLinks}>
                <Pressable
                  onPress={() => setShowSecrets((v) => !v)}
                  hitSlop={8}
                  style={styles.microIconBtn}
                >
                  <Ionicons
                    name={showSecrets ? 'eye-off-outline' : 'eye-outline'}
                    size={13}
                    color={colors.accent}
                  />
                  <Text style={[styles.microLink, { color: colors.accent }]}>
                    {showSecrets ? (isZh ? '隐藏' : 'Hide') : isZh ? '显示' : 'Show'}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setGuideOpen((v) => !v)}
                  hitSlop={8}
                  style={styles.microIconBtn}
                >
                  <Ionicons
                    name="help-circle-outline"
                    size={14}
                    color={colors.textMuted}
                  />
                </Pressable>
              </View>
            </View>

            {mode === 'oauth' ? (
              <View style={styles.inputGroup}>
                <TextInput
                  value={clientId}
                  onChangeText={setClientId}
                  placeholder="Client ID"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="number-pad"
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.surface,
                      color: colors.textPrimary,
                      borderRadius: blockRadius,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                />
                <TextInput
                  value={clientSecret}
                  onChangeText={setClientSecret}
                  placeholder="Client Secret"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry={!showSecrets}
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.surface,
                      color: colors.textPrimary,
                      borderRadius: blockRadius,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                />
                <TextInput
                  value={refreshToken}
                  onChangeText={setRefreshToken}
                  placeholder="Refresh Token (activity:read_all)"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry={!showSecrets}
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.surface,
                      color: colors.textPrimary,
                      borderRadius: blockRadius,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                />
              </View>
            ) : (
              <TextInput
                value={accessToken}
                onChangeText={setAccessToken}
                placeholder="Access Token (activity:read_all)"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry={!showSecrets}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.surface,
                    color: colors.textPrimary,
                    borderRadius: blockRadius,
                    fontFamily: typography.mono.fontFamily,
                  },
                ]}
              />
            )}
          </View>

          {/* Collapsible 2-Line Setup Guide */}
          {guideOpen ? (
            <View
              style={[
                styles.guideWell,
                {
                  backgroundColor: colors.surface,
                  borderRadius: blockRadius,
                },
              ]}
            >
              <Text style={[styles.guideText, { color: colors.textSecondary }]}>
                {isZh
                  ? '1. 访问 strava.com/settings/api 获取 Client ID / Secret 与 activity:read_all 的 Refresh Token。\n2. 凭据仅存本机安全存储（SecureStore / localStorage），绝不写入数据库或云同步。'
                  : '1. Visit strava.com/settings/api to get your Client ID/Secret and an activity:read_all Refresh Token.\n2. Stored strictly in local secure storage — never synced or backed up.'}
              </Text>
              {Platform.OS === 'web' ? (
                <Text style={[styles.guideSubNote, { color: colors.warning }]}>
                  {isZh
                    ? '! 网页端可能受浏览器 CORS 限制，Android APK 可直连自动续期。'
                    : '! Web browsers may block OAuth POST via CORS; Android APK works directly.'}
                </Text>
              ) : null}
            </View>
          ) : null}

          {/* Equal-Height Action Row */}
          <View style={styles.actionRow}>
            <Pressable
              onPress={() => {
                void handleSaveAndTest();
              }}
              disabled={busy !== null || syncing}
              style={({ pressed }) => [
                styles.actionBtn,
                {
                  backgroundColor: isConnected ? colors.surface : colors.accent,
                  borderRadius: blockRadius,
                  opacity: pressed || busy !== null || syncing ? 0.7 : 1,
                },
              ]}
            >
              {busy === 'test' ? (
                <ActivityIndicator
                  size="small"
                  color={isConnected ? colors.accent : colors.accentText}
                />
              ) : (
                <>
                  <Ionicons
                    name="key-outline"
                    size={14}
                    color={isConnected ? colors.textPrimary : colors.accentText}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.actionBtnText,
                      { color: isConnected ? colors.textPrimary : colors.accentText },
                    ]}
                  >
                    {isZh ? '保存并测试' : 'Save & Test'}
                  </Text>
                </>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                void handlePullNow();
              }}
              disabled={busy !== null || syncing}
              style={({ pressed }) => [
                styles.actionBtn,
                {
                  backgroundColor: isConnected ? colors.accent : colors.surface,
                  borderRadius: blockRadius,
                  opacity: pressed || busy !== null || syncing ? 0.7 : 1,
                },
              ]}
            >
              {isPulling ? (
                <ActivityIndicator
                  size="small"
                  color={isConnected ? colors.accentText : colors.accent}
                />
              ) : (
                <>
                  <Ionicons
                    name="cloud-download-outline"
                    size={14}
                    color={isConnected ? colors.accentText : colors.textPrimary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.actionBtnText,
                      { color: isConnected ? colors.accentText : colors.textPrimary },
                    ]}
                  >
                    {isZh ? '拉取近 14 天' : 'Pull 14 Days'}
                  </Text>
                </>
              )}
            </Pressable>
          </View>

          {/* Subtle Clear Credentials Link */}
          {isConfigured ? (
            <View style={styles.clearRow}>
              <Pressable
                onPress={() => {
                  void handleClearCredentials();
                }}
                disabled={busy !== null || syncing}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.clearBtn,
                  { opacity: pressed ? 0.6 : 1 },
                ]}
              >
                <Ionicons
                  name="trash-outline"
                  size={13}
                  color={confirmClear ? colors.danger : colors.textMuted}
                />
                <Text
                  style={[
                    styles.clearBtnText,
                    { color: confirmClear ? colors.danger : colors.textMuted },
                  ]}
                >
                  {confirmClear
                    ? isZh
                      ? '再次点击确认清除凭据'
                      : 'Tap again to confirm clear'
                    : isZh
                      ? '清除凭据'
                      : 'Clear credentials'}
                </Text>
              </Pressable>
              {confirmClear ? (
                <Pressable onPress={() => setConfirmClear(false)} hitSlop={8}>
                  <Text style={[styles.clearCancelText, { color: colors.textSecondary }]}>
                    {isZh ? '取消' : 'Cancel'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* Inline Result / Last Sync Summary Well */}
          {feedback || config.lastSummary ? (
            <View
              style={[
                styles.summaryWell,
                {
                  backgroundColor:
                    feedback?.kind === 'error' ? colors.dangerSoft : colors.surface,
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
              <View style={styles.summaryTextCol}>
                <Text
                  style={[
                    styles.summaryText,
                    {
                      color:
                        feedback?.kind === 'error' ? colors.danger : colors.textPrimary,
                    },
                  ]}
                >
                  {feedback?.text ?? config.lastSummary}
                </Text>
                {config.lastSyncAt ? (
                  <Text
                    style={[
                      styles.summaryTime,
                      {
                        color: colors.textMuted,
                        fontFamily: typography.mono.fontFamily,
                      },
                    ]}
                  >
                    {isZh ? '上次拉取 ' : 'Last pull '}
                    {formatSyncTime(config.lastSyncAt)}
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
  rowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  rowLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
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
  segmentedTrack: {
    flexDirection: 'row',
    padding: 3,
    gap: 4,
  },
  segmentedTab: {
    flex: 1,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  segmentedLabel: {
    fontSize: 12,
    lineHeight: 16,
  },
  fieldsWrap: {
    gap: 8,
  },
  fieldsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionMicroLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  headerLinks: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  microIconBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  microLink: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  inputGroup: {
    gap: 8,
  },
  input: {
    height: 38,
    paddingHorizontal: 12,
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  guideWell: {
    padding: 12,
    gap: 4,
  },
  guideText: {
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '400',
  },
  guideSubNote: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    height: 38,
    paddingHorizontal: 12,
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
  clearRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  clearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
  },
  clearBtnText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
  },
  clearCancelText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  summaryWell: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
  },
  summaryTextCol: {
    flex: 1,
    gap: 2,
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
