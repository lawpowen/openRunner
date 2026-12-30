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
import type { AppNavTab } from '../services/aiAgentTools';
import type { PlannedWorkout } from '@openrunner/core';

export type AiCoachTab = 'chat' | 'prompt' | 'proposals';

export function AiCoachScreen({
  initialTab,
  onPlanApplied,
  onNavigateTab,
  onStartWorkout,
  onOpenActivity,
}: {
  initialTab?: 'chat' | 'prompt' | 'proposals';
  onPlanApplied?: () => void;
  onNavigateTab?: (tab: AppNavTab) => void;
  onStartWorkout?: (workout: PlannedWorkout) => void;
  onOpenActivity?: (activityId?: string) => void;
}): React.ReactElement {
  const {
    aiProviders,
    activeAiProvider,
    pendingProposals,
    saveAiProvider,
    theme,
    locale,
  } = useApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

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

  const shortProviderName = (() => {
    if (isMockActive) {
      return isZh ? '离线模拟教练' : 'Demo Coach';
    }
    const raw = activeAiProvider?.name ?? (isZh ? '本地模型' : 'Local LLM');
    if (/ollama/i.test(raw)) return isZh ? '本地模型' : 'Ollama LAN';
    return raw.length > 18 ? `${raw.slice(0, 17)}…` : raw;
  })();

  const pillDotColor = isMockActive ? colors.warning : colors.success;
  const pillTextColor = isMockActive
    ? isZine
      ? colors.textPrimary
      : colors.warning
    : colors.success;

  const segmentOuterRadius = isZine || isChrono ? 8 : 12;
  const segmentInnerRadius = isZine || isChrono ? 6 : 10;

  const tabs: Array<{ key: AiCoachTab; label: string }> = [
    { key: 'chat', label: isZh ? '对话调课' : 'Chat' },
    { key: 'prompt', label: isZh ? '提示词/导入' : 'Prompt' },
    {
      key: 'proposals',
      label: `${isZh ? '提案' : 'Inbox'}${
        pendingProposals.length > 0 ? ` (${pendingProposals.length})` : ''
      }`,
    },
  ];

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      {/* Compact Header + 3-Segment Control matching showcase */}
      <View style={styles.headerWrap}>
        <View style={styles.titleRow}>
          <View style={styles.titleCol}>
            <Text style={[styles.eyebrow, { color: colors.textSecondary }]}>
              {isZh ? '自备 AI / 本地大模型' : 'BYO AI / LOCAL LLM'}
            </Text>
            <Text
              style={[
                styles.title,
                {
                  color: colors.textPrimary,
                  fontFamily: surface.displayFontFamily,
                },
              ]}
            >
              {isZh ? 'AI 跑步教练' : 'AI Coach'}
            </Text>
          </View>

          <Pressable
            onPress={() => setPickerVisible(true)}
            accessibilityRole="button"
            accessibilityLabel={isZh ? '切换 AI 模型服务' : 'Switch AI Provider'}
            style={({ pressed }) => [
              styles.providerPill,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: isZine || isChrono ? 6 : 999,
                borderWidth: isZine ? 1.5 : 0,
                borderColor: colors.border,
                opacity: pressed ? 0.76 : 1,
              },
            ]}
          >
            <View style={[styles.statusDot, { backgroundColor: pillDotColor }]} />
            <Text
              numberOfLines={1}
              style={[styles.providerPillText, { color: pillTextColor }]}
            >
              {shortProviderName}
            </Text>
          </Pressable>
        </View>

        {/* Clean 3-Segment Control */}
        <View
          style={[
            styles.segmentTrack,
            {
              backgroundColor: colors.surfaceMuted,
              borderRadius: segmentOuterRadius,
              borderWidth: isZine ? 1.5 : 0,
              borderColor: colors.border,
            },
          ]}
        >
          {tabs.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <Pressable
                key={tab.key}
                onPress={() => setActiveTab(tab.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: isActive }}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: isActive ? colors.surface : 'transparent',
                    borderRadius: segmentInnerRadius,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.segmentLabel,
                    {
                      color: isActive ? colors.textPrimary : colors.textSecondary,
                    },
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Active Sub-Tab Body */}
      <View style={styles.body}>
        {activeTab === 'chat' ? (
          <CoachChatPane
            onPlanApplied={onPlanApplied}
            onNavigateTab={onNavigateTab}
            onStartWorkout={onStartWorkout}
            onOpenActivity={onOpenActivity}
          />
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
            style={[surface.cardStyle, styles.pickerSheet, theme.shadows.elevated]}
          >
            <View
              style={[
                styles.pickerHeader,
                { borderBottomColor: hairlineColor },
              ]}
            >
              <View style={{ flex: 1 }}>
                <Text style={[styles.eyebrow, { color: colors.textSecondary }]}>
                  {isZh ? 'AI 模型接口' : 'BYO AI PROVIDER'}
                </Text>
                <Text
                  style={[
                    styles.modalTitle,
                    {
                      color: colors.textPrimary,
                      fontFamily: surface.displayFontFamily,
                    },
                  ]}
                >
                  {isZh ? '切换当前模型接口' : 'Switch Active Provider'}
                </Text>
              </View>
              <Pressable onPress={() => setPickerVisible(false)} hitSlop={10}>
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </Pressable>
            </View>

            <ScrollView style={styles.pickerScroll}>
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
                      idx > 0
                        ? {
                            borderTopWidth: StyleSheet.hairlineWidth,
                            borderTopColor: hairlineColor,
                          }
                        : null,
                      {
                        backgroundColor: isSelected
                          ? colors.surfaceMuted
                          : pressed
                            ? colors.surfaceElevated
                            : 'transparent',
                      },
                    ]}
                  >
                    <View style={{ flex: 1, marginRight: 10 }}>
                      <View style={styles.providerOptionTop}>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.providerOptionName,
                            {
                              color: isSelected ? colors.accent : colors.textPrimary,
                            },
                          ]}
                        >
                          {provider.name}
                        </Text>
                        <Text
                          style={[
                            styles.providerModeText,
                            {
                              color: liveReady ? colors.success : colors.textMuted,
                              fontFamily: typography.mono.fontFamily,
                            },
                          ]}
                        >
                          {isLan ? 'LAN' : hasKey ? 'LIVE' : 'DEMO'}
                        </Text>
                      </View>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.providerOptionSub,
                          {
                            color: colors.textSecondary,
                            fontFamily: typography.mono.fontFamily,
                          },
                        ]}
                      >
                        {provider.modelId} · {provider.baseUrl}
                      </Text>
                    </View>

                    <Text
                      style={[
                        styles.selectedMark,
                        { color: isSelected ? colors.accent : colors.textMuted },
                      ]}
                    >
                      {isSelected ? '●' : '○'}
                    </Text>
                  </Pressable>
                );
              })}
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
    minHeight: 0,
  },
  headerWrap: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 10,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  titleCol: {
    flexShrink: 1,
  },
  eyebrow: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 1.0,
    textTransform: 'uppercase',
  },
  title: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: '800',
    letterSpacing: -0.4,
    marginTop: 1,
  },
  providerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: 150,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginRight: 5,
  },
  providerPillText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
  },
  segmentTrack: {
    flexDirection: 'row',
    padding: 2,
    marginTop: 12,
  },
  segmentBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  segmentLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    padding: 20,
  },
  pickerSheet: {
    maxWidth: 420,
    width: '100%',
    alignSelf: 'center',
    overflow: 'hidden',
  },
  pickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '800',
    marginTop: 2,
  },
  pickerScroll: {
    maxHeight: 320,
  },
  providerOption: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  providerOptionTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  providerOptionName: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    flexShrink: 1,
  },
  providerModeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  providerOptionSub: {
    fontSize: 10,
    lineHeight: 14,
    marginTop: 2,
  },
  selectedMark: {
    fontSize: 13,
    fontWeight: '700',
  },
  pickerFooter: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  pickerHint: {
    fontSize: 11,
    lineHeight: 15,
  },
});
