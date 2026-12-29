import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import {
  parseAndRepairPatchJson,
  parseAndRepairPlanJson,
  type PlannedWorkout,
} from '@openrunner/core';
import { AppProvider, useApp, useTheme } from './src/store/AppContext';
import { PlanScreen } from './src/screens/PlanScreen';
import { RunScreen } from './src/screens/RunScreen';
import { StatsScreen } from './src/screens/StatsScreen';
import { AiCoachScreen } from './src/screens/AiCoachScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { OnboardingWizard } from './src/components/onboarding/OnboardingWizard';
import { restoreSavedWebAppIcon } from './src/services/appIconSwitcher';
import { useAiChatStore } from './src/services/aiChatStore';
import { SPACING, THEME_SKINS, TYPOGRAPHY } from './src/theme/tokens';

type TabKey = 'plan' | 'run' | 'stats' | 'ai' | 'settings';
type AiSubTab = 'chat' | 'prompt' | 'proposals';

function OpenRunnerShell(): React.ReactElement {
  const {
    isReady,
    needsOnboarding,
    t,
    locale,
    pendingProposals,
    activePlan,
    saveProposal,
  } = useApp();
  const { theme, skinId, setSkinId } = useTheme();
  const { colors, surface } = theme;
  const aiChatState = useAiChatStore();
  const hasRunningAiJob = Object.values(aiChatState.sendingSessionIds).some(Boolean);

  const [activeTab, setActiveTab] = useState<TabKey>('plan');
  const [selectedWorkout, setSelectedWorkout] = useState<PlannedWorkout | null>(null);
  const [statsFocusActivityId, setStatsFocusActivityId] = useState<string | null>(null);
  const [aiInitialTab, setAiInitialTab] = useState<AiSubTab>('chat');
  const [aiTabNonce, setAiTabNonce] = useState<number>(0);
  const [skinDrawerOpen, setSkinDrawerOpen] = useState<boolean>(false);

  const handleDeepLink = useCallback(
    async (url: string | null | undefined) => {
      if (!url || !url.startsWith('openrunner://import')) {
        return;
      }
      try {
        const parsed = new URL(url);
        const rawPayload = parsed.searchParams.get('payload');
        if (!rawPayload) return;
        const decoded = decodeURIComponent(rawPayload);
        const patchResult = parseAndRepairPatchJson(decoded);
        if (patchResult.ok) {
          await saveProposal({
            id: `dl_patch_${Date.now()}`,
            origin: 'manual_import',
            proposalType: 'plan_patch',
            targetPlanId: activePlan?.id ?? patchResult.data.planId,
            summary:
              patchResult.data.rationale ||
              (locale === 'zh-CN' ? '通过深链导入的计划微调建议' : 'Incoming plan adjustment via deep link'),
            payloadJson: JSON.stringify(patchResult.data),
            status: 'pending',
            createdAt: new Date().toISOString(),
          });
          setAiInitialTab('proposals');
          setAiTabNonce((n) => n + 1);
          setActiveTab('ai');
          return;
        }
        const planResult = parseAndRepairPlanJson(decoded);
        if (planResult.ok) {
          await saveProposal({
            id: `dl_plan_${Date.now()}`,
            origin: 'manual_import',
            proposalType: 'full_plan',
            summary:
              locale === 'zh-CN'
                ? `导入训练计划：${planResult.data.meta.title}`
                : `Import plan: ${planResult.data.meta.title}`,
            payloadJson: JSON.stringify(planResult.data),
            status: 'pending',
            createdAt: new Date().toISOString(),
          });
          setAiInitialTab('proposals');
          setAiTabNonce((n) => n + 1);
          setActiveTab('ai');
        }
      } catch {
        // Ignore malformed deep links
      }
    },
    [activePlan?.id, saveProposal],
  );

  useEffect(() => {
    restoreSavedWebAppIcon();
  }, []);

  useEffect(() => {
    void Linking.getInitialURL().then(handleDeepLink);
    const sub = Linking.addEventListener('url', (event) => {
      void handleDeepLink(event.url);
    });
    return () => {
      sub.remove();
    };
  }, [handleDeepLink]);

  const handleStartWorkout = useCallback((workout: PlannedWorkout) => {
    setSelectedWorkout(workout);
    setActiveTab('run');
  }, []);

  const handleOpenAiProposals = useCallback(() => {
    setAiInitialTab('proposals');
    setAiTabNonce((n) => n + 1);
    setActiveTab('ai');
  }, []);

  const handleNavigateToStats = useCallback((activityId?: string) => {
    setStatsFocusActivityId(activityId ?? null);
    setActiveTab('stats');
  }, []);

  const handlePlanApplied = useCallback(() => {
    setActiveTab('plan');
  }, []);

  if (!isReady) {
    return (
      <View style={[styles.loadingRoot, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[TYPOGRAPHY.captionStrong, { color: colors.textSecondary, marginTop: SPACING.md }]}>
          openRunner
        </Text>
      </View>
    );
  }

  if (needsOnboarding) {
    return (
      <OnboardingWizard
        onFinished={(targetTab) => {
          setActiveTab(targetTab);
        }}
      />
    );
  }

  const tabs: Array<{
    key: TabKey;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    activeIcon: keyof typeof Ionicons.glyphMap;
    badge?: number;
    isWorking?: boolean;
    isPrimary?: boolean;
  }> = [
    { key: 'plan', label: t('tabs.plan'), icon: 'reorder-three-outline', activeIcon: 'reorder-three' },
    { key: 'stats', label: t('tabs.stats'), icon: 'bar-chart-outline', activeIcon: 'bar-chart' },
    { key: 'run', label: t('tabs.run'), icon: 'play', activeIcon: 'play', isPrimary: true },
    {
      key: 'ai',
      label: t('tabs.coach'),
      icon: 'sparkles-outline',
      activeIcon: 'sparkles',
      badge: pendingProposals.length,
      isWorking: hasRunningAiJob,
    },
    { key: 'settings', label: t('tabs.settings'), icon: 'ellipse-outline', activeIcon: 'settings-outline' },
  ];

  const isRunHudDark = activeTab === 'run' && surface.hudIsDark;
  const isDarkStatusBar = theme.mode === 'dark' || isRunHudDark;
  const activeSkinMeta = THEME_SKINS.find((s) => s.id === skinId) ?? THEME_SKINS[9]!;
  const isFloatingDock = surface.dockVariant === 'floating';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';

  const topBarBg = activeTab === 'run' ? colors.hudBg : colors.bg;
  const topBarText = activeTab === 'run' ? colors.hudTextPrimary : colors.textPrimary;
  const topBarSub = activeTab === 'run' ? colors.hudTextSecondary : colors.textMuted;
  const topBarChipBg = activeTab === 'run' ? colors.hudSurface : colors.surfaceMuted;

  return (
    <View
      style={[
        styles.outerFrame,
        {
          backgroundColor:
            Platform.OS === 'web'
              ? theme.mode === 'dark'
                ? '#050507'
                : '#E4E5E9'
              : colors.bg,
        },
      ]}
    >
      <SafeAreaView
        edges={['top', 'left', 'right']}
        style={[
          styles.appContainer,
          {
            backgroundColor: topBarBg,
            borderColor: colors.border,
          },
          Platform.OS === 'web' ? styles.webMobileShell : null,
        ]}
      >
        <StatusBar style={isDarkStatusBar ? 'light' : 'dark'} />

        {/* Ultra-slim Top Utility Strip (1-tap skin drawer) */}
        <View style={[styles.skinBarHost, { backgroundColor: topBarBg }]}>
          <View style={styles.skinBarHeader}>
            <Text
              style={[
                styles.brandMark,
                { color: topBarSub, fontFamily: surface.numericFontFamily },
              ]}
            >
              openRunner
            </Text>
            <Pressable
              onPress={() => setSkinDrawerOpen((v) => !v)}
              accessibilityRole="button"
              accessibilityLabel={locale === 'zh-CN' ? '切换界面皮肤' : 'Switch UI skin'}
              style={({ pressed }) => [
                styles.skinTrigger,
                {
                  backgroundColor: topBarChipBg,
                  borderRadius: isZine || isChrono ? 6 : 999,
                  borderWidth: isZine ? 1.5 : 0,
                  borderColor: colors.border,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <View style={styles.swatchRow}>
                <View style={[styles.miniSwatch, { backgroundColor: activeSkinMeta.swatches[0] }]} />
                <View style={[styles.miniSwatch, { backgroundColor: activeSkinMeta.swatches[3] }]} />
              </View>
              <Text style={[styles.skinTriggerLabel, { color: topBarText }]}>
                {activeSkinMeta.code} {locale === 'zh-CN' ? activeSkinMeta.shortZh : activeSkinMeta.shortEn}
              </Text>
              <Ionicons
                name={skinDrawerOpen ? 'chevron-up' : 'chevron-down'}
                size={11}
                color={topBarSub}
              />
            </Pressable>
          </View>

          {skinDrawerOpen ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.skinPillScroll}
            >
              {THEME_SKINS.map((skin) => {
                const selected = skin.id === skinId;
                return (
                  <Pressable
                    key={skin.id}
                    onPress={() => {
                      setSkinId(skin.id);
                      setSkinDrawerOpen(false);
                    }}
                    style={({ pressed }) => [
                      styles.skinChip,
                      {
                        backgroundColor: selected
                          ? colors.accent
                          : activeTab === 'run'
                            ? colors.hudSurface
                            : colors.surface,
                        borderRadius: isZine || isChrono ? 6 : 999,
                        borderWidth: isZine ? 1.5 : StyleSheet.hairlineWidth,
                        borderColor: selected ? colors.accent : colors.border,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <View style={styles.swatchRow}>
                      <View style={[styles.miniSwatch, { backgroundColor: skin.swatches[0] }]} />
                      <View style={[styles.miniSwatch, { backgroundColor: skin.swatches[3] }]} />
                    </View>
                    <Text
                      style={[
                        styles.skinChipText,
                        {
                          color: selected
                            ? colors.accentText
                            : activeTab === 'run'
                              ? colors.hudTextPrimary
                              : colors.textPrimary,
                        },
                      ]}
                    >
                      {skin.code} {locale === 'zh-CN' ? skin.shortZh : skin.shortEn}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}
        </View>

        <View style={styles.screenHost}>
          {activeTab === 'plan' && (
            <PlanScreen
              onStartWorkout={handleStartWorkout}
              onOpenAiProposals={handleOpenAiProposals}
            />
          )}
          {activeTab === 'run' && (
            <RunScreen
              selectedWorkout={selectedWorkout}
              onClearSelectedWorkout={() => setSelectedWorkout(null)}
              onNavigateToStats={handleNavigateToStats}
            />
          )}
          {activeTab === 'stats' && (
            <StatsScreen
              initialActivityId={statsFocusActivityId}
              onClearInitialActivity={() => setStatsFocusActivityId(null)}
            />
          )}
          {activeTab === 'ai' && (
            <AiCoachScreen
              key={`ai_${aiTabNonce}`}
              initialTab={aiInitialTab}
              onPlanApplied={handlePlanApplied}
            />
          )}
          {activeTab === 'settings' && <SettingsScreen />}
        </View>

        {/* Exact Preview-Matched Bottom Navigation Dock */}
        <SafeAreaView
          edges={['bottom']}
          style={[
            isFloatingDock
              ? [styles.floatingDockOuter, { backgroundColor: activeTab === 'run' ? colors.hudBg : colors.bg }]
              : [
                  styles.barDockOuter,
                  {
                    backgroundColor: colors.tabBarBg,
                    borderTopColor: colors.tabBarBorder,
                    borderTopWidth: isZine ? 2 : 1,
                  },
                ],
          ]}
        >
          <View
            style={[
              styles.tabBar,
              isFloatingDock
                ? [
                    styles.floatingDockInner,
                    {
                      backgroundColor: colors.tabBarBg,
                      borderColor: colors.tabBarBorder,
                    },
                  ]
                : null,
            ]}
          >
            {tabs.map((tab) => {
              const isActive = activeTab === tab.key;
              const tint = isActive ? colors.tabActive : colors.tabInactive;

              if (tab.isPrimary) {
                const pillBg = isActive ? colors.accent : colors.accentSoft;
                const pillFg = isActive
                  ? colors.accentText
                  : isZine
                    ? '#0D0D0D'
                    : colors.accent;

                return (
                  <Pressable
                    key={tab.key}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: isActive }}
                    accessibilityLabel={tab.label}
                    onPress={() => setActiveTab(tab.key)}
                    style={({ pressed }) => [
                      styles.primaryTabSlot,
                      { opacity: pressed ? 0.84 : 1 },
                    ]}
                  >
                    <View
                      style={[
                        styles.primaryTabPill,
                        {
                          backgroundColor: pillBg,
                          borderRadius: isZine || isChrono ? 6 : 999,
                          borderWidth: isZine ? 1.5 : 0,
                          borderColor: '#0D0D0D',
                        },
                      ]}
                    >
                      <MaterialCommunityIcons name="run-fast" size={18} color={pillFg} />
                    </View>
                  </Pressable>
                );
              }

              return (
                <Pressable
                  key={tab.key}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: isActive }}
                  accessibilityLabel={tab.label}
                  onPress={() => setActiveTab(tab.key)}
                  style={({ pressed }) => [
                    styles.tabItem,
                    { opacity: pressed ? 0.72 : 1 },
                  ]}
                >
                  <View style={styles.iconContainer}>
                    <Ionicons
                      name={isActive ? tab.activeIcon : tab.icon}
                      size={18}
                      color={tint}
                    />
                    {tab.badge && tab.badge > 0 ? (
                      <View style={[styles.badgeDot, { backgroundColor: colors.accent }]}>
                        <Text style={[styles.badgeText, { color: colors.accentText }]}>
                          {tab.badge > 9 ? '9+' : String(tab.badge)}
                        </Text>
                      </View>
                    ) : tab.isWorking ? (
                      <View style={[styles.badgeDot, { backgroundColor: colors.emerald }]}>
                        <Text style={[styles.badgeText, { color: '#FFFFFF' }]}>…</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.tabLabel,
                      {
                        color: tint,
                        fontWeight: isActive ? '700' : '600',
                      },
                    ]}
                  >
                    {tab.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </SafeAreaView>
      </SafeAreaView>
    </View>
  );
}

export default function App(): React.ReactElement {
  return (
    <SafeAreaProvider>
      <AppProvider>
        <OpenRunnerShell />
      </AppProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  loadingRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outerFrame: {
    flex: 1,
    alignItems: 'center',
  },
  appContainer: {
    flex: 1,
    width: '100%',
  },
  webMobileShell: {
    maxWidth: 420,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  skinBarHost: {
    paddingHorizontal: SPACING.lg,
    paddingTop: 6,
    paddingBottom: 2,
  },
  skinBarHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandMark: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  skinTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  swatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  miniSwatch: {
    width: 7,
    height: 7,
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(128,128,128,0.4)',
  },
  skinTriggerLabel: {
    fontSize: 10,
    fontWeight: '700',
  },
  skinPillScroll: {
    paddingTop: 6,
    paddingBottom: 4,
    gap: 6,
  },
  skinChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  skinChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  screenHost: {
    flex: 1,
  },
  barDockOuter: {},
  floatingDockOuter: {
    paddingHorizontal: 12,
    paddingBottom: 10,
    paddingTop: 4,
  },
  floatingDockInner: {
    borderRadius: 16,
    borderWidth: 1,
  },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 4,
    paddingVertical: 6,
    minHeight: 50,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 2,
    gap: 2,
  },
  iconContainer: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    width: 24,
    height: 20,
  },
  badgeDot: {
    position: 'absolute',
    top: -3,
    right: -6,
    minWidth: 14,
    height: 14,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  badgeText: {
    fontSize: 9,
    fontWeight: '800',
  },
  tabLabel: {
    fontSize: 10,
    letterSpacing: 0.1,
  },
  primaryTabSlot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryTabPill: {
    width: 44,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
