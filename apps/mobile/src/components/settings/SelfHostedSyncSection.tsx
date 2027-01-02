import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useApp, useSyncStatus } from '../../store/AppContext';
import { getPreSyncRollbackBackupInfo } from '../../db/repository';
import { InfoTipButton } from '../common/InfoTipButton';
import { ToggleSwitch } from '../common/ToggleSwitch';
import {
  checkSyncServerHealth,
  getSyncConfig,
  getSyncHistory,
  isInsecurePublicHttpUrl,
  pushSyncSnapshot,
  saveSyncConfig,
  type SyncConfig,
  type SyncHistoryEntry,
} from '../../services/syncClient';

export interface SelfHostedSyncSectionProps {
  embedded?: boolean;
  hairlineColor?: string;
}

type SyncBusyAction =
  | 'test'
  | 'sync'
  | 'push'
  | 'pull'
  | 'history'
  | 'restore_rev'
  | 'rollback'
  | null;

interface SyncFeedback {
  kind: 'success' | 'error';
  text: string;
}

function formatShortTimestamp(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const mins = String(date.getMinutes()).padStart(2, '0');
  return `${month}-${day} ${hours}:${mins}`;
}

export function SelfHostedSyncSection({
  embedded = true,
  hairlineColor: hairlineProp,
}: SelfHostedSyncSectionProps): React.ReactElement {
  const {
    exportFullJsonBackup,
    forcePullFromHub,
    restoreHistoricalRevision,
    theme,
    locale,
  } = useApp();
  const {
    syncState,
    triggerSyncNow,
    setAutoSyncEnabled,
    refreshSyncConfig,
    restoreLocalRollbackBackup,
  } = useSyncStatus();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const lineColor = hairlineProp ?? (isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border);
  const blockRadius = isZine || isChrono ? 6 : 10;

  const [expanded, setExpanded] = useState(false);
  const [serverUrl, setServerUrl] = useState('');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [busyAction, setBusyAction] = useState<SyncBusyAction>(null);
  const [feedback, setFeedback] = useState<SyncFeedback | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyList, setHistoryList] = useState<SyncHistoryEntry[]>([]);
  const [confirmRestoreRev, setConfirmRestoreRev] = useState<number | null>(null);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [confirmAdvanced, setConfirmAdvanced] = useState<'push' | 'pull' | 'rollback' | null>(null);
  const [rollbackInfo, setRollbackInfo] = useState<{ exists: boolean; sizeBytes?: number }>({
    exists: false,
  });

  const refreshRollbackInfo = async (): Promise<void> => {
    const info = await getPreSyncRollbackBackupInfo();
    setRollbackInfo(info);
  };

  useEffect(() => {
    let active = true;
    void getSyncConfig().then((cfg) => {
      if (!active) return;
      setServerUrl(cfg.serverUrl);
      setToken(cfg.token);
    });
    void getPreSyncRollbackBackupInfo().then((info) => {
      if (!active) return;
      setRollbackInfo(info);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!expanded) return;
    let active = true;
    void getPreSyncRollbackBackupInfo().then((info) => {
      if (!active) return;
      setRollbackInfo(info);
    });
    return () => {
      active = false;
    };
  }, [expanded]);

  const persistInputs = async (): Promise<SyncConfig> => {
    const saved = await saveSyncConfig({
      serverUrl,
      token,
    });
    setServerUrl(saved.serverUrl);
    setToken(saved.token);
    await refreshSyncConfig();
    return saved;
  };

  const handleTestConnection = async (): Promise<void> => {
    setFeedback(null);
    setConfirmAdvanced(null);
    const trimmedUrl = serverUrl.trim();
    if (!trimmedUrl) {
      setFeedback({
        kind: 'error',
        text: isZh ? '请先输入同步服务器地址。' : 'Enter a Sync Server URL first.',
      });
      return;
    }
    setBusyAction('test');
    try {
      // Connection tests remain strictly provisional and never mutate stored SyncConfig or lastRevision.
      const result = await checkSyncServerHealth(
        { serverUrl: trimmedUrl, token: token.trim() },
        locale,
      );
      if (result.ok) {
        setFeedback({
          kind: 'success',
          text: isZh ? `连接成功：${result.message}` : `Connected: ${result.message}`,
        });
      } else {
        setFeedback({
          kind: 'error',
          text: result.message,
        });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncNow = async (): Promise<void> => {
    setFeedback(null);
    setConfirmAdvanced(null);
    setBusyAction('sync');
    try {
      await persistInputs();
      const result = await triggerSyncNow();
      setFeedback({
        kind: result.ok ? 'success' : 'error',
        text: result.message,
      });
      await refreshRollbackInfo();
      if (result.ok && historyOpen) {
        const rows = await getSyncHistory(undefined, locale).catch(() => historyList);
        setHistoryList(rows);
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleHistory = async (): Promise<void> => {
    if (historyOpen) {
      setHistoryOpen(false);
      setConfirmRestoreRev(null);
      return;
    }
    setFeedback(null);
    setConfirmRestoreRev(null);
    setBusyAction('history');
    try {
      const cfg = await persistInputs();
      const rows = await getSyncHistory(cfg, locale);
      setHistoryList(rows);
      setHistoryOpen(true);
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreRevision = async (revision: number): Promise<void> => {
    setFeedback(null);
    setBusyAction('restore_rev');
    try {
      const cfg = await persistInputs();
      const restored = await restoreHistoricalRevision(revision, cfg);
      await refreshSyncConfig();
      await refreshRollbackInfo();
      setConfirmRestoreRev(null);
      const sizeKb = Math.max(1, Math.round(restored.sizeBytes / 1024));
      setFeedback({
        kind: 'success',
        text: isZh
          ? `已回滚到版本 #${restored.revision}（${sizeKb} KB）。自动同步已暂停，避免覆盖云端最新记录。`
          : `Restored revision #${restored.revision} (${sizeKb} KB). Auto-sync was paused to prevent overwriting the cloud head.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleForcePush = async (): Promise<void> => {
    setFeedback(null);
    setBusyAction('push');
    try {
      const cfg = await persistInputs();
      const backupJson = await exportFullJsonBackup();
      const pushed = await pushSyncSnapshot(backupJson, cfg, locale, { force: true });
      await refreshSyncConfig();
      setConfirmAdvanced(null);
      const sizeKb = Math.max(1, Math.round(pushed.sizeBytes / 1024));
      setFeedback({
        kind: 'success',
        text: isZh
          ? `已强制推送 #${pushed.revision}（${sizeKb} KB）`
          : `Force pushed #${pushed.revision} (${sizeKb} KB).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleForcePull = async (): Promise<void> => {
    setFeedback(null);
    setBusyAction('pull');
    try {
      const cfg = await persistInputs();
      const pulled = await forcePullFromHub(cfg);
      await refreshSyncConfig();
      await refreshRollbackInfo();
      setConfirmAdvanced(null);
      const sizeKb = Math.max(1, Math.round(pulled.sizeBytes / 1024));
      setFeedback({
        kind: 'success',
        text: isZh
          ? `已拉取覆盖 #${pulled.revision}（${sizeKb} KB）`
          : `Pulled & restored #${pulled.revision} (${sizeKb} KB).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreRollbackBackup = async (): Promise<void> => {
    setFeedback(null);
    setBusyAction('rollback');
    try {
      const ok = await restoreLocalRollbackBackup();
      await refreshRollbackInfo();
      await refreshSyncConfig();
      setConfirmAdvanced(null);
      if (ok) {
        setFeedback({
          kind: 'success',
          text: isZh
            ? '已恢复同步前本地快照，已标记本地待同步。'
            : 'Pre-sync local rollback snapshot restored. Marked pending sync.',
        });
      } else {
        setFeedback({
          kind: 'error',
          text: isZh
            ? '尚无同步前本地快照。'
            : 'No pre-sync rollback snapshot yet.',
        });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const isConfigured = serverUrl.trim().length > 0 || syncState.configured;
  const insecurePublicHttp = isInsecurePublicHttpUrl(serverUrl);
  const rev = syncState.lastRevision;

  const rightSummary = (() => {
    if (!isConfigured) {
      return isZh ? '可选 · 未配置' : 'Optional';
    }
    if (syncState.status === 'syncing') {
      return isZh ? '同步中…' : 'Syncing…';
    }
    if (syncState.status === 'offline_pending' || syncState.pendingPush) {
      return isZh ? '待同步' : 'Pending';
    }
    if (syncState.autoSyncEnabled && rev && rev > 0) {
      return isZh ? `自动同步 · #${rev}` : `Auto · #${rev}`;
    }
    if (rev && rev > 0) {
      return isZh ? `版本 #${rev}` : `Rev #${rev}`;
    }
    return isZh ? '已配置' : 'Configured';
  })();

  const statusLine = (() => {
    if (!isConfigured) return null;
    if (syncState.status === 'syncing') {
      return {
        color: colors.accent,
        icon: 'sync-outline' as const,
        text: isZh ? '正在与托管服务同步…' : 'Syncing with hub…',
      };
    }
    if (syncState.status === 'offline_pending' || syncState.pendingPush) {
      return {
        color: colors.warning,
        icon: 'cloud-offline-outline' as const,
        text: isZh ? '离线待同步（联网后自动推送）' : 'Pending offline (auto-pushes online)',
      };
    }
    if (rev && rev > 0) {
      const timeStr = formatShortTimestamp(syncState.lastSyncAt);
      return {
        color: colors.success,
        icon: 'checkmark-circle-outline' as const,
        text: timeStr
          ? isZh
            ? `已同步 · #${rev} · ${timeStr}`
            : `Synced · #${rev} · ${timeStr}`
          : isZh
            ? `已同步 · #${rev}`
            : `Synced · #${rev}`,
      };
    }
    return null;
  })();

  const content = (
    <View>
      {/* Crisp Hairline Trigger Row */}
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
          {isZh ? '自托管同步服务' : 'Self-Hosted Sync'}
        </Text>
        <Text
          style={[
            styles.rowValue,
            {
              color: expanded
                ? colors.accent
                : syncState.status === 'offline_pending'
                  ? colors.warning
                  : isConfigured
                    ? colors.textSecondary
                    : colors.textMuted,
              fontFamily: rev ? typography.mono.fontFamily : undefined,
            },
          ]}
        >
          {rightSummary} {expanded ? '▾' : '▸'}
        </Text>
      </Pressable>

      {/* Clean Minimal Expanded Drawer */}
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
          {/* Auto Bidirectional Sync Toggle + Security InfoTip */}
          <Pressable
            onPress={() => {
              void setAutoSyncEnabled(!syncState.autoSyncEnabled);
            }}
            accessibilityRole="switch"
            accessibilityState={{ checked: syncState.autoSyncEnabled }}
            style={styles.autoSyncRow}
          >
            <View style={styles.labelCluster}>
              <Text style={[styles.autoSyncLabel, { color: colors.textPrimary }]}>
                {isZh ? '自动双向同步' : 'Auto Bidirectional Sync'}
              </Text>
              <InfoTipButton
                title={isZh ? '数据安全保护' : 'Data Safety Protections'}
                accessibilityLabel={isZh ? '同步安全说明' : 'Sync safety details'}
                items={
                  isZh
                    ? [
                        '乐观锁防覆盖：多设备同时修改时自动触发无损合并，不丢跑步记录与 PR',
                        'SHA-256 完整性校验：上传与下载均校验哈希，损坏数据直接中止恢复',
                        '防误清空保护：空白或重置设备默认禁止覆盖云端已有数据',
                        '历史快照回滚：云端保留最近 30 份版本，恢复前本地也会先保留回滚备份',
                        '凭证隔离：AI 网关 API Key 与敏感请求头不会上传到云端',
                      ]
                    : [
                        'Optimistic locking: concurrent multi-device edits trigger lossless merge',
                        'SHA-256 integrity checks on every upload and download',
                        'Empty-wipe guard blocks blank devices from overwriting cloud data',
                        'Cloud keeps the latest 30 revisions; local rollback copy saved before restore',
                        'Credential isolation: AI API keys & sensitive headers are never synced',
                      ]
                }
              />
            </View>
            <ToggleSwitch interactive={false} value={syncState.autoSyncEnabled} />
          </Pressable>

          {/* Live Sync Status Line */}
          {statusLine ? (
            <View style={styles.statusRow}>
              <Ionicons name={statusLine.icon} size={13} color={statusLine.color} />
              <Text
                style={[
                  styles.metaLine,
                  {
                    color: statusLine.color,
                    fontFamily: typography.mono.fontFamily,
                  },
                ]}
              >
                {statusLine.text}
              </Text>
            </View>
          ) : null}

          {/* Server URL Input */}
          <View style={styles.fieldBlock}>
            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
              {isZh ? '服务器地址' : 'Server URL'}
            </Text>
            <TextInput
              value={serverUrl}
              onChangeText={setServerUrl}
              onBlur={() => {
                if (serverUrl.trim()) {
                  void persistInputs().catch(() => {
                    // Wait for explicit action to show validation error
                  });
                }
              }}
              placeholder="https://my-hub.tail.ts.net:10012"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={[
                styles.compactInput,
                {
                  backgroundColor: colors.surface,
                  color: colors.textPrimary,
                  borderRadius: blockRadius,
                  fontFamily: typography.mono.fontFamily,
                },
              ]}
            />
            {insecurePublicHttp ? (
              <Text style={[styles.warnText, { color: colors.warning }]}>
                {isZh
                  ? '! 公网地址建议使用 HTTPS 或 Tailscale 私网加密传输'
                  : '! Prefer HTTPS or Tailscale for non-local hosts'}
              </Text>
            ) : null}
          </View>

          {/* Bearer Token Input */}
          <View style={styles.fieldBlock}>
            <View style={styles.fieldLabelRow}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {isZh ? '访问令牌' : 'Bearer Token'}
              </Text>
              <Pressable onPress={() => setShowToken((v) => !v)} hitSlop={8}>
                <Text style={[styles.microLink, { color: colors.accent }]}>
                  {showToken ? (isZh ? '隐藏' : 'Hide') : isZh ? '显示' : 'Show'}
                </Text>
              </Pressable>
            </View>
            <TextInput
              value={token}
              onChangeText={setToken}
              placeholder={isZh ? '选填' : 'Optional'}
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry={!showToken}
              style={[
                styles.compactInput,
                {
                  backgroundColor: colors.surface,
                  color: colors.textPrimary,
                  borderRadius: blockRadius,
                  fontFamily: typography.mono.fontFamily,
                },
              ]}
            />
          </View>

          {/* Primary 3-Button Row: Test | Sync Now | History (30) */}
          <View style={styles.actionRow}>
            <Pressable
              onPress={() => {
                void handleTestConnection();
              }}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.testBtn,
                {
                  backgroundColor: colors.surface,
                  borderRadius: blockRadius,
                  opacity: pressed || busyAction !== null ? 0.65 : 1,
                },
              ]}
            >
              {busyAction === 'test' ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Text style={[styles.actionBtnText, { color: colors.textPrimary }]}>
                  {isZh ? '测试' : 'Test'}
                </Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                void handleSyncNow();
              }}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.syncBtn,
                {
                  backgroundColor: colors.accent,
                  borderRadius: blockRadius,
                  opacity: pressed || busyAction !== null ? 0.72 : 1,
                },
              ]}
            >
              {busyAction === 'sync' ? (
                <ActivityIndicator size="small" color={colors.accentText} />
              ) : (
                <Text style={[styles.actionBtnText, { color: colors.accentText }]}>
                  {isZh ? '立即同步' : 'Sync Now'}
                </Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                void handleToggleHistory();
              }}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.historyBtn,
                {
                  backgroundColor: historyOpen ? colors.accentSoft : colors.surface,
                  borderRadius: blockRadius,
                  opacity: pressed || busyAction !== null ? 0.65 : 1,
                },
              ]}
            >
              {busyAction === 'history' ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Text
                  style={[
                    styles.actionBtnText,
                    { color: historyOpen ? (isZine ? colors.textPrimary : colors.accent) : colors.textPrimary },
                  ]}
                >
                  {isZh ? '历史 (30)' : 'History'}
                </Text>
              )}
            </Pressable>
          </View>

          {/* Collapsible Cloud History Rollback List */}
          {historyOpen ? (
            <View
              style={[
                styles.historyPanel,
                { backgroundColor: colors.surface, borderRadius: blockRadius },
              ]}
            >
              {historyList.length === 0 ? (
                <Text style={[styles.historyEmpty, { color: colors.textMuted }]}>
                  {isZh ? '云端暂无历史版本' : 'No cloud revisions yet'}
                </Text>
              ) : (
                historyList.slice(0, 8).map((entry, idx) => {
                  const kb = Math.max(1, Math.round(entry.sizeBytes / 1024));
                  const isConfirming = confirmRestoreRev === entry.revision;
                  return (
                    <View
                      key={entry.revision}
                      style={[
                        styles.historyRow,
                        idx > 0
                          ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: lineColor }
                          : null,
                      ]}
                    >
                      <View style={{ flex: 1, gap: 1 }}>
                        <Text
                          style={[
                            styles.historyTitle,
                            { color: colors.textPrimary, fontFamily: typography.mono.fontFamily },
                          ]}
                        >
                          #{entry.revision} · {formatShortTimestamp(entry.updatedAt) || '—'}
                        </Text>
                        <Text numberOfLines={1} style={[styles.historyMeta, { color: colors.textMuted }]}>
                          {(entry.deviceId || (isZh ? '未知设备' : 'Device'))} · {kb} KB
                        </Text>
                      </View>
                      <Pressable
                        disabled={busyAction !== null}
                        onPress={() => {
                          if (isConfirming) {
                            void handleRestoreRevision(entry.revision);
                          } else {
                            setConfirmRestoreRev(entry.revision);
                          }
                        }}
                        style={[
                          styles.historyRestoreBtn,
                          {
                            backgroundColor: isConfirming ? colors.warning : colors.surfaceMuted,
                            borderRadius: Math.max(4, blockRadius - 3),
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.historyRestoreText,
                            { color: isConfirming ? colors.textInverse : colors.textPrimary },
                          ]}
                        >
                          {isConfirming
                            ? isZh
                              ? '确认'
                              : 'Confirm'
                            : isZh
                              ? '恢复'
                              : 'Restore'}
                        </Text>
                      </Pressable>
                    </View>
                  );
                })
              )}
            </View>
          ) : null}

          {/* Quiet Advanced Manual Override Toggle */}
          <Pressable
            onPress={() => {
              setAdvancedOpen((v) => !v);
              setConfirmAdvanced(null);
            }}
            style={styles.advancedToggle}
          >
            <Text style={[styles.advancedToggleText, { color: colors.textMuted }]}>
              {isZh ? '手动覆盖操作' : 'Manual overrides'} {advancedOpen ? '▴' : '▾'}
            </Text>
          </Pressable>

          {advancedOpen ? (
            <View style={{ gap: 8 }}>
              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => setConfirmAdvanced(confirmAdvanced === 'push' ? null : 'push')}
                  disabled={busyAction !== null}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    styles.syncBtn,
                    {
                      backgroundColor: colors.surface,
                      borderRadius: blockRadius,
                      opacity: pressed || busyAction !== null ? 0.65 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.actionBtnText, { color: colors.textPrimary }]}>
                    {isZh ? '强制推送 ↑' : 'Force Push ↑'}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => setConfirmAdvanced(confirmAdvanced === 'pull' ? null : 'pull')}
                  disabled={busyAction !== null}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    styles.syncBtn,
                    {
                      backgroundColor: colors.surface,
                      borderRadius: blockRadius,
                      opacity: pressed || busyAction !== null ? 0.65 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.actionBtnText, { color: colors.textPrimary }]}>
                    {isZh ? '拉取覆盖 ↓' : 'Pull Overwrite ↓'}
                  </Text>
                </Pressable>
              </View>

              <View
                style={[
                  styles.rollbackRow,
                  { backgroundColor: colors.surface, borderRadius: blockRadius },
                ]}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.rollbackTitle, { color: colors.textPrimary }]}>
                    {isZh ? '恢复同步前本地快照' : 'Restore Pre-Sync Backup'}
                  </Text>
                  <Text
                    style={[
                      styles.rollbackMeta,
                      {
                        color: colors.textMuted,
                        fontFamily: rollbackInfo.exists ? typography.mono.fontFamily : undefined,
                      },
                    ]}
                  >
                    {rollbackInfo.exists
                      ? rollbackInfo.sizeBytes
                        ? isZh
                          ? `本地快照已就绪 · ${Math.max(1, Math.round(rollbackInfo.sizeBytes / 1024))} KB`
                          : `Local snapshot ready · ${Math.max(1, Math.round(rollbackInfo.sizeBytes / 1024))} KB`
                        : isZh
                          ? '本地快照已就绪'
                          : 'Local snapshot ready'
                      : isZh
                        ? '尚无同步前本地快照'
                        : 'No pre-sync rollback snapshot yet'}
                  </Text>
                </View>
                <Pressable
                  onPress={() =>
                    setConfirmAdvanced(confirmAdvanced === 'rollback' ? null : 'rollback')
                  }
                  disabled={!rollbackInfo.exists || busyAction !== null}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isZh ? '恢复同步前本地快照' : 'Restore Pre-Sync Backup'
                  }
                  style={({ pressed }) => [
                    styles.historyRestoreBtn,
                    {
                      backgroundColor:
                        confirmAdvanced === 'rollback' ? colors.warning : colors.surfaceMuted,
                      borderRadius: Math.max(4, blockRadius - 3),
                      opacity: !rollbackInfo.exists || busyAction !== null ? 0.45 : pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.historyRestoreText,
                      {
                        color:
                          confirmAdvanced === 'rollback'
                            ? colors.textInverse
                            : rollbackInfo.exists
                              ? colors.textPrimary
                              : colors.textMuted,
                      },
                    ]}
                  >
                    {isZh ? '恢复快照' : 'Restore'}
                  </Text>
                </Pressable>
              </View>

              {confirmAdvanced ? (
                <View
                  style={[
                    styles.confirmBar,
                    { backgroundColor: colors.surface, borderRadius: blockRadius },
                  ]}
                >
                  <Text style={[styles.confirmText, { color: colors.textSecondary }]}>
                    {confirmAdvanced === 'push'
                      ? isZh
                        ? '跳过冲突合并，直接用本机数据覆盖云端？'
                        : 'Skip merge and overwrite the cloud snapshot with this device?'
                      : confirmAdvanced === 'pull'
                        ? isZh
                          ? '用云端最新快照覆盖本机（会先保留本地回滚备份）？'
                          : 'Overwrite local database with latest cloud snapshot (local backup saved)?'
                        : isZh
                          ? '确定用同步前保留的本地快照覆盖当前本机数据？恢复后将标记待同步。'
                          : 'Restore the pre-sync local snapshot over current local data? Changes will be marked pending sync.'}
                  </Text>
                  <View style={styles.confirmActions}>
                    <Pressable
                      onPress={() => setConfirmAdvanced(null)}
                      disabled={busyAction !== null}
                      style={[
                        styles.confirmBtn,
                        { backgroundColor: colors.surfaceMuted, borderRadius: blockRadius },
                      ]}
                    >
                      <Text style={[styles.confirmBtnText, { color: colors.textPrimary }]}>
                        {isZh ? '取消' : 'Cancel'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        if (confirmAdvanced === 'push') void handleForcePush();
                        else if (confirmAdvanced === 'pull') void handleForcePull();
                        else void handleRestoreRollbackBackup();
                      }}
                      disabled={busyAction !== null}
                      style={[
                        styles.confirmBtn,
                        { backgroundColor: colors.warning, borderRadius: blockRadius },
                      ]}
                    >
                      {busyAction === 'push' ||
                      busyAction === 'pull' ||
                      busyAction === 'rollback' ? (
                        <ActivityIndicator size="small" color={colors.textInverse} />
                      ) : (
                        <Text style={[styles.confirmBtnText, { color: colors.textInverse }]}>
                          {confirmAdvanced === 'push'
                            ? isZh
                              ? '确认推送'
                              : 'Confirm Push'
                            : confirmAdvanced === 'pull'
                              ? isZh
                                ? '确认覆盖'
                                : 'Confirm Pull'
                              : isZh
                                ? '确认恢复'
                                : 'Confirm Restore'}
                        </Text>
                      )}
                    </Pressable>
                  </View>
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Inline Feedback Line */}
          {feedback ? (
            <Text
              style={[
                styles.feedbackText,
                {
                  color: feedback.kind === 'success' ? colors.success : colors.danger,
                },
              ]}
            >
              {feedback.kind === 'success' ? '✓ ' : '! '}
              {feedback.text}
            </Text>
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
    gap: 10,
  },
  rowLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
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
    gap: 10,
  },
  autoSyncRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  labelCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flex: 1,
  },
  autoSyncLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  metaLine: {
    fontSize: 11,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  fieldBlock: {
    gap: 4,
  },
  fieldLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  fieldLabel: {
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: '600',
  },
  warnText: {
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: '500',
    marginTop: 2,
  },
  microLink: {
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: '700',
  },
  compactInput: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 11.5,
    lineHeight: 15,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  actionBtn: {
    height: 36,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  testBtn: {
    flex: 0.75,
  },
  syncBtn: {
    flex: 1.2,
  },
  historyBtn: {
    flex: 1.0,
  },
  actionBtnText: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: '700',
  },
  historyPanel: {
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  historyEmpty: {
    fontSize: 11,
    lineHeight: 15,
    paddingVertical: 10,
    textAlign: 'center',
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
  },
  historyTitle: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  historyMeta: {
    fontSize: 10,
    lineHeight: 13,
  },
  historyRestoreBtn: {
    paddingHorizontal: 10,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyRestoreText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  advancedToggle: {
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  advancedToggleText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
  },
  rollbackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  rollbackTitle: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: '600',
  },
  rollbackMeta: {
    fontSize: 10.5,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  confirmBar: {
    padding: 10,
    gap: 8,
  },
  confirmText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
  },
  confirmActions: {
    flexDirection: 'row',
    gap: 6,
  },
  confirmBtn: {
    flex: 1,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtnText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  feedbackText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
});
