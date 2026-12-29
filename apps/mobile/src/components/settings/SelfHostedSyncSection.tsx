import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useApp } from '../../store/AppContext';
import {
  checkSyncServerHealth,
  getSyncConfig,
  pullSyncSnapshot,
  pushSyncSnapshot,
  saveSyncConfig,
} from '../../services/syncClient';

export interface SelfHostedSyncSectionProps {
  embedded?: boolean;
  hairlineColor?: string;
}

type SyncBusyAction = 'test' | 'push' | 'pull' | null;

interface SyncFeedback {
  kind: 'success' | 'error';
  text: string;
}

function formatShortTimestamp(iso?: string): string {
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
  const { exportFullJsonBackup, importFullJsonBackup, theme, locale } = useApp();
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
  const [lastRevision, setLastRevision] = useState<number | undefined>(undefined);
  const [lastSyncAt, setLastSyncAt] = useState<string | undefined>(undefined);
  const [busyAction, setBusyAction] = useState<SyncBusyAction>(null);
  const [confirmingPull, setConfirmingPull] = useState(false);
  const [feedback, setFeedback] = useState<SyncFeedback | null>(null);

  useEffect(() => {
    let active = true;
    void getSyncConfig().then((cfg) => {
      if (!active) return;
      setServerUrl(cfg.serverUrl);
      setToken(cfg.token);
      setLastRevision(cfg.lastRevision);
      setLastSyncAt(cfg.lastSyncAt);
    });
    return () => {
      active = false;
    };
  }, []);

  const persistInputs = async (): Promise<{ serverUrl: string; token: string }> => {
    const saved = await saveSyncConfig({
      serverUrl,
      token,
    });
    setServerUrl(saved.serverUrl);
    setToken(saved.token);
    return { serverUrl: saved.serverUrl, token: saved.token };
  };

  const handleTestConnection = async (): Promise<void> => {
    setFeedback(null);
    setConfirmingPull(false);
    setBusyAction('test');
    try {
      const cfg = await persistInputs();
      const result = await checkSyncServerHealth(cfg, locale);
      if (result.ok) {
        if (typeof result.revision === 'number' && result.revision > 0) {
          setLastRevision(result.revision);
        }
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

  const handlePushBackup = async (): Promise<void> => {
    setFeedback(null);
    setConfirmingPull(false);
    setBusyAction('push');
    try {
      const cfg = await persistInputs();
      const backupJson = await exportFullJsonBackup();
      const pushed = await pushSyncSnapshot(backupJson, cfg, locale);
      setLastRevision(pushed.revision);
      setLastSyncAt(pushed.updatedAt);
      const sizeKb = Math.max(1, Math.round(pushed.sizeBytes / 1024));
      setFeedback({
        kind: 'success',
        text: isZh
          ? `已推送快照 Rev #${pushed.revision}（${sizeKb} KB）`
          : `Pushed snapshot Rev #${pushed.revision} (${sizeKb} KB).`,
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

  const handleConfirmPullRestore = async (): Promise<void> => {
    setFeedback(null);
    setBusyAction('pull');
    try {
      const cfg = await persistInputs();
      const pulled = await pullSyncSnapshot(cfg, locale);
      await importFullJsonBackup(pulled.snapshotJson);
      if (pulled.revision > 0) {
        setLastRevision(pulled.revision);
      }
      setLastSyncAt(new Date().toISOString());
      setConfirmingPull(false);
      const sizeKb = Math.max(1, Math.round(pulled.sizeBytes / 1024));
      const revLabel = pulled.revision > 0 ? ` Rev #${pulled.revision}` : '';
      setFeedback({
        kind: 'success',
        text: isZh
          ? `已拉取并恢复${revLabel}（${sizeKb} KB）`
          : `Pulled & restored${revLabel} (${sizeKb} KB).`,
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

  const isConfigured = serverUrl.trim().length > 0;
  const rightSummary = (() => {
    if (!isConfigured) {
      return isZh ? '可选 · 未配置' : 'Optional';
    }
    if (lastRevision && lastRevision > 0) {
      return isZh ? `版本 #${lastRevision}` : `Rev #${lastRevision}`;
    }
    return isZh ? '已配置' : 'Configured';
  })();

  const metaSummary = (() => {
    const revStr =
      lastRevision && lastRevision > 0
        ? isZh
          ? `版本 #${lastRevision}`
          : `Rev #${lastRevision}`
        : isZh
          ? 'SQLite 快照'
          : 'SQLite Snapshot';
    const timeStr = formatShortTimestamp(lastSyncAt);
    return timeStr
      ? `${isZh ? '局域网 / Tailscale' : 'LAN / Tailscale'} · ${revStr} · ${timeStr}`
      : `${isZh ? '私有同步中心' : 'Docker Hub'} · ${revStr} · ${isZh ? '100% 私有' : '100% Private'}`;
  })();

  const content = (
    <View>
      {/* Crisp 12px Hairline Trigger Row */}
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
                : isConfigured
                  ? colors.textSecondary
                  : colors.textMuted,
              fontFamily: lastRevision ? typography.mono.fontFamily : undefined,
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
          <Text
            style={[
              styles.metaLine,
              {
                color: colors.textMuted,
                fontFamily: typography.mono.fontFamily,
              },
            ]}
          >
            {metaSummary}
          </Text>

          {/* Server URL Input */}
          <View style={styles.fieldBlock}>
            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
              {isZh ? '同步服务器地址 (Server URL)' : 'Server URL'}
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
              placeholder="http://my-hub.tail.ts.net:8792"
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
          </View>

          {/* Bearer Token Input */}
          <View style={styles.fieldBlock}>
            <View style={styles.fieldLabelRow}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {isZh ? '访问令牌 (Bearer Token)' : 'Bearer Token'}
              </Text>
              <Pressable
                onPress={() => setShowToken((v) => !v)}
                hitSlop={8}
              >
                <Text style={[styles.microLink, { color: colors.accent }]}>
                  {showToken ? (isZh ? '隐藏' : 'Hide') : isZh ? '显示' : 'Show'}
                </Text>
              </Pressable>
            </View>
            <TextInput
              value={token}
              onChangeText={setToken}
              placeholder={isZh ? '可选 · 对应 OPENRUNNER_SYNC_TOKEN' : 'Optional · OPENRUNNER_SYNC_TOKEN'}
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

          {/* Compact 3-Action Bar: Test | Push Backup ↑ | Pull & Restore ↓ */}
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
                void handlePushBackup();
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
              {busyAction === 'push' ? (
                <ActivityIndicator size="small" color={colors.accentText} />
              ) : (
                <Text style={[styles.actionBtnText, { color: colors.accentText }]}>
                  {isZh ? '推送备份 ↑' : 'Push Backup ↑'}
                </Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                setFeedback(null);
                setConfirmingPull((v) => !v);
              }}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.syncBtn,
                {
                  backgroundColor: confirmingPull ? colors.accentSoft : colors.surface,
                  borderRadius: blockRadius,
                  opacity: pressed || busyAction !== null ? 0.65 : 1,
                },
              ]}
            >
              {busyAction === 'pull' ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Text
                  style={[
                    styles.actionBtnText,
                    { color: confirmingPull ? colors.accent : colors.textPrimary },
                  ]}
                >
                  {isZh ? '拉取恢复 ↓' : 'Pull & Restore ↓'}
                </Text>
              )}
            </Pressable>
          </View>

          {/* Inline 2-Tap Restore Guard */}
          {confirmingPull ? (
            <View
              style={[
                styles.confirmBar,
                {
                  backgroundColor: colors.surface,
                  borderRadius: blockRadius,
                },
              ]}
            >
              <Text style={[styles.confirmText, { color: colors.textSecondary }]}>
                {isZh
                  ? '将使用云端最新快照覆盖当前本地数据库，确认继续？'
                  : 'Overwrite local database with the latest server snapshot?'}
              </Text>
              <View style={styles.confirmActions}>
                <Pressable
                  onPress={() => setConfirmingPull(false)}
                  disabled={busyAction === 'pull'}
                  style={[
                    styles.confirmBtn,
                    {
                      backgroundColor: colors.surfaceMuted,
                      borderRadius: blockRadius,
                    },
                  ]}
                >
                  <Text style={[styles.confirmBtnText, { color: colors.textPrimary }]}>
                    {isZh ? '取消' : 'Cancel'}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    void handleConfirmPullRestore();
                  }}
                  disabled={busyAction === 'pull'}
                  style={[
                    styles.confirmBtn,
                    {
                      backgroundColor: colors.warning,
                      borderRadius: blockRadius,
                    },
                  ]}
                >
                  {busyAction === 'pull' ? (
                    <ActivityIndicator size="small" color={colors.textInverse} />
                  ) : (
                    <Text style={[styles.confirmBtnText, { color: colors.textInverse }]}>
                      {isZh ? '确认恢复 ↓' : 'Confirm Restore ↓'}
                    </Text>
                  )}
                </Pressable>
              </View>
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
    paddingVertical: 10,
    gap: 9,
  },
  metaLine: {
    fontSize: 10,
    lineHeight: 14,
  },
  fieldBlock: {
    gap: 3,
  },
  fieldLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  fieldLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
  },
  microLink: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
  },
  compactInput: {
    paddingHorizontal: 9,
    paddingVertical: 7,
    fontSize: 11.5,
    lineHeight: 15,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 2,
  },
  actionBtn: {
    paddingVertical: 8,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  testBtn: {
    flex: 0.72,
  },
  syncBtn: {
    flex: 1.14,
  },
  actionBtnText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  confirmBar: {
    padding: 9,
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
    paddingVertical: 7,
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
