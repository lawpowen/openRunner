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
import { useCoreApp } from '../store/AppContext';
import {
  hasProviderApiKey,
  isLocalNetworkUrl,
  isProviderMockFallback,
} from '../services/aiClient';
import { CoachChatPane } from '../components/ai/CoachChatPane';
import { PromptExportImportPane } from '../components/ai/PromptExportImportPane';
import { ProposalsInboxPane } from '../components/ai/ProposalsInboxPane';
import { ProviderManagerModal } from '../components/settings/ProviderManagerModal';
import type { AppNavTab } from '../services/aiAgentTools';
import type { PlannedWorkout } from '@openrunner/core';

export type AiCoachTab = 'chat' | 'prompt' | 'proposals';

export function AiCoachScreen({
  initialTab,
  initialPromptMode,
  initialDraftPrompt,
  onConsumeDraftPrompt,
  onPlanApplied,
  onNavigateTab,
  onStartWorkout,
  onOpenActivity,
}: {
  initialTab?: 'chat' | 'prompt' | 'proposals';
  initialPromptMode?: 'generate' | 'extract';
  initialDraftPrompt?: string | null;
  onConsumeDraftPrompt?: () => void;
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
  } = useCoreApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  const [activeTab, setActiveTab] = useState<AiCoachTab>(initialTab ?? 'chat');
  const [promptMode, setPromptMode] = useState<'generate' | 'extract' | undefined>(
    initialPromptMode,
  );
  const [pickerVisible, setPickerVisible] = useState(false);
  const [managerVisible, setManagerVisible] = useState(false);
  const [editingProvider, setEditingProvider] = useState<AiProviderConfig | null>(null);
  const [isMockActive, setIsMockActive] = useState(true);
  const [keyPresenceMap, setKeyPresenceMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (initialPromptMode) {
      setPromptMode(initialPromptMode);
    }
  }, [initialPromptMode]);

  const handleOpenPlanBuilder = (): void => {
    setPromptMode('generate');
    setActiveTab('prompt');
  };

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
  }, [activeAiProvider, aiProviders, pickerVisible, managerVisible]);

  const handleSelectProvider = async (provider: AiProviderConfig): Promise<void> => {
    await saveAiProvider({ ...provider, isDefault: true });
    setPickerVisible(false);
  };

  const handleOpenAddProvider = (): void => {
    setPickerVisible(false);
    setEditingProvider(null);
    setManagerVisible(true);
  };

  const handleOpenEditProvider = (provider: AiProviderConfig): void => {
    setPickerVisible(false);
    setEditingProvider(provider);
    setManagerVisible(true);
  };

  const shortProviderName = (() => {
    if (!activeAiProvider) {
      return isZh ? '选择 AI 模型' : 'Choose LLM';
    }
    if (isMockActive) {
      return isZh ? '离线模拟教练' : 'Demo Coach';
    }
    const raw = activeAiProvider.name;
    if (/ollama/i.test(raw)) return isZh ? '本地模型' : 'Ollama LAN';
    return raw.length > 26 ? `${raw.slice(0, 25)}…` : raw;
  })();

  const pillDotColor = !activeAiProvider
    ? colors.textMuted
    : isMockActive
      ? colors.warning
      : colors.success;
  const pillTextColor = !activeAiProvider
    ? colors.textPrimary
    : isMockActive
      ? isZine
        ? colors.textPrimary
        : colors.warning
      : colors.success;

  const segmentOuterRadius = isZine || isChrono ? 8 : 12;
  const segmentInnerRadius = isZine || isChrono ? 6 : 10;

  const tabs: Array<{ key: AiCoachTab; label: string }> = [
    { key: 'chat', label: isZh ? '对话调课' : 'Chat' },
    { key: 'prompt', label: isZh ? '生成/导入' : 'Plan Builder' },
    {
      key: 'proposals',
      label: `${isZh ? '提案' : 'Proposals'}${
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
                borderRadius: isZine || isChrono ? 6 : 10,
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
            <Ionicons
              name="chevron-down"
              size={13}
              color={pillTextColor}
              style={styles.pillChevron}
            />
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
                testID={`ai-tab-${tab.key}`}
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
            initialDraftPrompt={initialDraftPrompt}
            onConsumeDraftPrompt={onConsumeDraftPrompt}
            onPlanApplied={onPlanApplied}
            onOpenPlanBuilder={handleOpenPlanBuilder}
            onNavigateTab={onNavigateTab}
            onStartWorkout={onStartWorkout}
            onOpenActivity={onOpenActivity}
          />
        ) : activeTab === 'prompt' ? (
          <PromptExportImportPane
            initialMode={promptMode}
            onPlanApplied={onPlanApplied}
            onOpenProposals={() => setActiveTab('proposals')}
            onOpenProviderPicker={() => setPickerVisible(true)}
          />
        ) : (
          <ProposalsInboxPane
            onPlanApplied={onPlanApplied}
            onOpenPlanBuilder={handleOpenPlanBuilder}
            onGoToChat={() => setActiveTab('chat')}
          />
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
              {aiProviders.length === 0 ? (
                <View style={styles.pickerEmpty}>
                  <Ionicons
                    name="options-outline"
                    size={22}
                    color={colors.textMuted}
                  />
                  <Text style={[styles.pickerEmptyText, { color: colors.textSecondary }]}>
                    {isZh
                      ? '暂未配置 AI 模型，点击下方按钮添加或切换预设'
                      : 'No AI providers configured yet. Add one below.'}
                  </Text>
                </View>
              ) : (
                aiProviders.map((provider, idx) => {
                  const isSelected = activeAiProvider?.id === provider.id;
                  const hasKey = Boolean(keyPresenceMap[provider.id]);
                  const isLan =
                    (provider.providerType === 'openai_compat' ||
                      provider.providerType === 'gemini') &&
                    isLocalNetworkUrl(provider.baseUrl);
                  const liveReady = hasKey || isLan;
                  const modeLabel = isLan ? '✓ LAN' : hasKey ? '✓ LIVE' : '• DEMO';

                  return (
                    <View
                      key={provider.id}
                      style={[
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
                            : 'transparent',
                        },
                      ]}
                    >
                      <Pressable
                        onPress={() => {
                          void handleSelectProvider(provider);
                        }}
                        style={({ pressed }) => [
                          styles.providerOptionMain,
                          pressed ? { opacity: 0.72 } : null,
                        ]}
                      >
                        <View style={{ flex: 1, marginRight: 8 }}>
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
                            <View
                              style={[
                                styles.providerModeTag,
                                {
                                  backgroundColor: liveReady
                                    ? colors.emeraldSoft
                                    : colors.surfaceMuted,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.providerModeText,
                                  {
                                    color: liveReady ? colors.success : colors.textMuted,
                                    fontFamily: typography.mono.fontFamily,
                                  },
                                ]}
                              >
                                {modeLabel}
                              </Text>
                            </View>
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

                      <Pressable
                        onPress={() => handleOpenEditProvider(provider)}
                        accessibilityRole="button"
                        accessibilityLabel={
                          isZh ? `编辑 ${provider.name}` : `Edit ${provider.name}`
                        }
                        hitSlop={6}
                        style={({ pressed }) => [
                          styles.providerEditBtn,
                          {
                            backgroundColor: pressed ? colors.surfaceElevated : 'transparent',
                            borderRadius: isZine || isChrono ? 6 : 8,
                          },
                        ]}
                      >
                        <Ionicons
                          name="settings-outline"
                          size={16}
                          color={colors.textSecondary}
                        />
                      </Pressable>
                    </View>
                  );
                })
              )}
            </ScrollView>

            <View
              style={[
                styles.pickerFooter,
                { borderTopColor: hairlineColor },
              ]}
            >
              <Pressable
                onPress={handleOpenAddProvider}
                accessibilityRole="button"
                accessibilityLabel={
                  isZh ? '配置或添加 AI 模型' : 'Configure or Add AI Provider'
                }
                style={({ pressed }) => [
                  styles.pickerAddBtn,
                  {
                    backgroundColor: pressed ? colors.accentPressed : colors.accent,
                    borderRadius: isZine || isChrono ? 6 : 10,
                    borderWidth: isZine ? 1.5 : 0,
                    borderColor: '#0D0D0D',
                  },
                ]}
              >
                <Ionicons
                  name="add"
                  size={16}
                  color={colors.accentText}
                />
                <Text
                  style={[styles.pickerAddBtnText, { color: colors.accentText }]}
                >
                  {isZh ? '配置 / 添加 AI 模型' : 'Configure / Add AI Provider'}
                </Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <ProviderManagerModal
        visible={managerVisible}
        editingProvider={editingProvider}
        onClose={() => setManagerVisible(false)}
      />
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
    paddingVertical: 6,
    maxWidth: 196,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginRight: 6,
  },
  providerPillText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  pillChevron: {
    marginLeft: 4,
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
    paddingLeft: 16,
    paddingRight: 8,
  },
  providerOptionMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingRight: 8,
  },
  providerOptionTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  providerOptionName: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    flexShrink: 1,
  },
  providerModeTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  providerModeText: {
    fontSize: 10,
    lineHeight: 12,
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
  providerEditBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickerEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 24,
    gap: 8,
  },
  pickerEmptyText: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
  },
  pickerFooter: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  pickerAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    gap: 6,
  },
  pickerAddBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
});
