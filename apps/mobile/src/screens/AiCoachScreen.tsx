import React, { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { AiProviderConfig } from '@openrunner/core';
import { useApp } from '../store/AppContext';
import {
  hasProviderApiKey,
  isLocalNetworkUrl,
  isProviderMockFallback,
} from '../services/aiClient';
import { CoachChatPane } from '../components/ai/CoachChatPane';
import { PromptExportImportPane } from '../components/ai/PromptExportImportPane';
import { ProposalsInboxPane } from '../components/ai/ProposalsInboxPane';

export type AiCoachTab = 'chat' | 'prompt' | 'proposals';

export function AiCoachScreen({
  initialTab,
  onPlanApplied,
}: {
  initialTab?: 'chat' | 'prompt' | 'proposals';
  onPlanApplied?: () => void;
}): React.ReactElement {
  const {
    aiProviders,
    activeAiProvider,
    pendingProposals,
    saveAiProvider,
    theme,
    locale,
    t,
  } = useApp();
  const { colors, surface, spacing, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const amberSoftFg = isZine ? colors.textPrimary : colors.amber;

  const [activeTab, setActiveTab] = useState<AiCoachTab>(initialTab ?? 'chat');
  const [pickerVisible, setPickerVisible] = useState(false);
  const [isMockActive, setIsMockActive] = useState(true);
  const [keyPresenceMap, setKeyPresenceMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const mock = await isProviderMockFallback(activeAiProvider);
      const entries = await Promise.all(
        aiProviders.map(async (p) => [p.id, await hasProviderApiKey(p.id)] as const),
      );
      if (!mounted) return;
      setIsMockActive(mock);
      setKeyPresenceMap(Object.fromEntries(entries));
    })();
    return () => {
      mounted = false;
    };
  }, [activeAiProvider, aiProviders, pickerVisible]);

  const handleSelectProvider = async (provider: AiProviderConfig): Promise<void> => {
    await saveAiProvider({ ...provider, isDefault: true });
    setPickerVisible(false);
  };

  const activeProviderPillLabel = isMockActive
    ? isZh
      ? '离线演示教练'
      : 'Offline Demo Coach'
    : activeAiProvider?.name ?? (isZh ? '离线演示教练' : 'Offline Demo Coach');

  const tabs: Array<{
    key: AiCoachTab;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    badge?: number;
  }> = [
    { key: 'chat', label: t('coach.chatTab'), icon: 'chatbubbles-outline' },
    { key: 'prompt', label: t('coach.importTab'), icon: 'code-working-outline' },
    {
      key: 'proposals',
      label: t('coach.proposalsTab'),
      icon: 'git-pull-request-outline',
      badge: pendingProposals.length,
    },
  ];

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      {/* Top Bar: Title + Active AI Provider Quick Switch Pill */}
      <View
        style={[
          styles.topBar,
          {
            backgroundColor: colors.bg,
            borderBottomColor: colors.border,
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.sm,
            paddingBottom: spacing.md,
          },
        ]}
      >
        <View style={styles.titleRow}>
          <View style={styles.titleLeft}>
            <Text style={[typography.h1, { color: colors.textPrimary }]}>
              {t('coach.title')}
            </Text>
          </View>

          <Pressable
            onPress={() => setPickerVisible(true)}
            style={({ pressed }) => [
              styles.providerPill,
              surface.subtleWellStyle,
              {
                backgroundColor: isMockActive ? colors.amberSoft : colors.emeraldSoft,
                borderRadius: surface.pillRadius,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.statusDot,
                { backgroundColor: isMockActive ? amberSoftFg : colors.emerald },
              ]}
            />
            <Text
              numberOfLines={1}
              style={[
                typography.captionStrong,
                {
                  color: isMockActive ? amberSoftFg : colors.emerald,
                  maxWidth: 155,
                },
              ]}
            >
              {activeProviderPillLabel}
            </Text>
            <Ionicons
              name="chevron-down"
              size={14}
              color={isMockActive ? amberSoftFg : colors.emerald}
              style={{ marginLeft: 4 }}
            />
          </Pressable>
        </View>

        {/* 3-Segment Sub-Tab Bar */}
        <View
          style={[
            styles.segmentTrack,
            surface.subtleWellStyle,
            {
              borderRadius: surface.buttonRadius,
              marginTop: spacing.md,
            },
          ]}
        >
          {tabs.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <Pressable
                key={tab.key}
                onPress={() => setActiveTab(tab.key)}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: isActive
                      ? theme.mode === 'dark'
                        ? colors.surface
                        : colors.surfaceElevated
                      : 'transparent',
                    borderRadius: Math.max(4, surface.buttonRadius - 3),
                    borderWidth: isActive && isZine ? 1.5 : 0,
                    borderColor: isZine ? colors.border : 'transparent',
                  },
                  isActive && theme.mode === 'light' && !isZine ? theme.shadows.card : null,
                ]}
              >
                <Ionicons
                  name={tab.icon}
                  size={14}
                  color={isActive ? colors.accent : colors.textSecondary}
                />
                <Text
                  numberOfLines={1}
                  style={[
                    typography.captionStrong,
                    {
                      color: isActive ? colors.textPrimary : colors.textSecondary,
                      marginLeft: 5,
                    },
                  ]}
                >
                  {tab.label}
                </Text>
                {tab.badge !== undefined && tab.badge > 0 ? (
                  <View
                    style={[
                      styles.badgePill,
                      { backgroundColor: colors.accent, borderRadius: surface.pillRadius },
                    ]}
                  >
                    <Text style={[typography.micro, { color: colors.accentText, fontSize: 10 }]}>
                      {tab.badge}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Active Sub-Tab Body */}
      <View style={styles.body}>
        {activeTab === 'chat' ? (
          <CoachChatPane onPlanApplied={onPlanApplied} />
        ) : activeTab === 'prompt' ? (
          <PromptExportImportPane onPlanApplied={onPlanApplied} />
        ) : (
          <ProposalsInboxPane onPlanApplied={onPlanApplied} />
        )}
      </View>

      {/* Quick Switch AI Provider Modal */}
      <Modal
        visible={pickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPickerVisible(false)}
      >
        <Pressable
          style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}
          onPress={() => setPickerVisible(false)}
        >
          <Pressable
            onPress={() => {}}
            style={[
              surface.cardStyle,
              styles.pickerSheet,
              { padding: spacing.lg },
              theme.shadows.elevated,
            ]}
          >
            <View style={styles.pickerHeader}>
              <Text style={[typography.h2, { color: colors.textPrimary }]}>
                {isZh ? '切换当前 AI 模型服务' : 'Switch Active AI Provider'}
              </Text>
              <Pressable onPress={() => setPickerVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>

            <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 4 }]}>
              {isZh
                ? '在「设置 → BYO AI 模型配置」中可添加更多模型或填写 API Key；无 Key 的云端模型将自动使用离线演示教练。'
                : 'Manage API keys or add local LAN Ollama / Claude / Gemini endpoints in Settings. Cloud providers without a key gracefully use Offline Demo Coach.'}
            </Text>

            <ScrollView style={{ maxHeight: 340, marginTop: spacing.md }}>
              <View style={[surface.subtleWellStyle, styles.providerListWell]}>
                {aiProviders.map((provider, idx) => {
                  const isSelected = activeAiProvider?.id === provider.id;
                  const hasKey = Boolean(keyPresenceMap[provider.id]);
                  const isLan =
                    provider.providerType === 'openai_compat' &&
                    isLocalNetworkUrl(provider.baseUrl);
                  const liveReady = hasKey || isLan;

                  return (
                    <Pressable
                      key={provider.id}
                      onPress={() => {
                        void handleSelectProvider(provider);
                      }}
                      style={({ pressed }) => [
                        styles.providerOption,
                        idx < aiProviders.length - 1
                          ? {
                              borderBottomWidth: StyleSheet.hairlineWidth,
                              borderBottomColor: colors.border,
                            }
                          : null,
                        {
                          backgroundColor: isSelected
                            ? colors.accentSoft
                            : pressed
                              ? colors.surfaceElevated
                              : 'transparent',
                        },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <View style={styles.providerOptionTop}>
                          <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                            {provider.name}
                          </Text>
                          <View
                            style={[
                              styles.modeTag,
                              {
                                backgroundColor: liveReady
                                  ? colors.emeraldSoft
                                  : colors.amberSoft,
                                borderRadius: surface.pillRadius,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                typography.micro,
                                { color: liveReady ? colors.emerald : amberSoftFg },
                              ]}
                            >
                              {isLan
                                ? 'LAN'
                                : hasKey
                                  ? 'LIVE'
                                  : isZh
                                    ? '演示模式'
                                    : 'MOCK'}
                            </Text>
                          </View>
                        </View>
                        <Text
                          numberOfLines={1}
                          style={[
                            typography.mono,
                            { color: colors.textSecondary, fontSize: 11, marginTop: 2 },
                          ]}
                        >
                          {provider.modelId} · {provider.baseUrl}
                        </Text>
                      </View>

                      <Ionicons
                        name={isSelected ? 'radio-button-on' : 'radio-button-off'}
                        size={20}
                        color={
                          isSelected
                            ? isZine
                              ? colors.textPrimary
                              : colors.accent
                            : colors.textMuted
                        }
                        style={{ marginLeft: 10 }}
                      />
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topBar: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  titleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  providerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    marginRight: 6,
  },
  segmentTrack: {
    flexDirection: 'row',
    padding: 3,
    gap: 3,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 6,
  },
  badgePill: {
    marginLeft: 5,
    paddingHorizontal: 6,
    paddingVertical: 1,
    minWidth: 18,
    alignItems: 'center',
  },
  body: {
    flex: 1,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    padding: 20,
  },
  pickerSheet: {
    maxWidth: 480,
    width: '100%',
    alignSelf: 'center',
  },
  pickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  providerListWell: {
    overflow: 'hidden',
  },
  providerOption: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  providerOptionTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modeTag: {
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
});
