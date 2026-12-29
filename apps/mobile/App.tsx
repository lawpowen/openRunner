import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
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
import { RADIUS, SPACING, TYPOGRAPHY } from './src/theme/tokens';

type TabKey = 'plan' | 'run' | 'stats' | 'ai' | 'settings';
type AiSubTab = 'chat' | 'prompt' | 'proposals';

function OpenRunnerShell(): React.ReactElement {
  const {
    isReady,
    t,
    themeMode,
    pendingProposals,
    activePlan,
    saveProposal,
  } = useApp();
  const { theme } = useTheme();

  const [activeTab, setActiveTab] = useState<TabKey>('plan');
  const [selectedWorkout, setSelectedWorkout] = useState<PlannedWorkout | null>(null);
  const [statsFocusActivityId, setStatsFocusActivityId] = useState<string | null>(null);
  const [aiInitialTab, setAiInitialTab] = useState<AiSubTab>('chat');
  const [aiTabNonce, setAiTabNonce] = useState<number>(0);

  const handleDeepLink = useCallback(
    async (url: string | null | undefined) => {
      if (!url || !url.startsWith('openrunner://import')) {
        return;
      }
      try {
        const parsed = new URL(url);
        const rawPayload = parsed.searchParams.get('payload');
        if (!rawPayload) {
          return;
        }
        const decoded = decodeURIComponent(rawPayload);
        const patchResult = parseAndRepairPatchJson(decoded);
        if (patchResult.ok) {
          await saveProposal({
            id: `dl_patch_${Date.now()}`,
            origin: 'manual_import',
            proposalType: 'plan_patch',
            targetPlanId: activePlan?.id ?? patchResult.data.planId,
            summary: patchResult.data.rationale || 'Incoming plan adjustment via deep link',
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
            summary: `Import plan: ${planResult.data.meta.title}`,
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
      <View style={[styles.loadingRoot, { backgroundColor: theme.colors.bg }]}>
        <ActivityIndicator size="large" color={theme.colors.accent} />
        <Text style={[TYPOGRAPHY.captionStrong, { color: theme.colors.textSecondary, marginTop: SPACING.md }]}>
          openRunner
        </Text>
      </View>
    );
  }

  const tabs: Array<{
    key: TabKey;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    activeIcon: keyof typeof Ionicons.glyphMap;
    badge?: number;
    isPrimary?: boolean;
  }> = [
    {
      key: 'plan',
      label: t('tabs.plan'),
      icon: 'calendar-outline',
      activeIcon: 'calendar',
    },
    {
      key: 'stats',
      label: t('tabs.stats'),
      icon: 'trophy-outline',
      activeIcon: 'trophy',
    },
    {
      key: 'run',
      label: t('tabs.run'),
      icon: 'play-circle-outline',
      activeIcon: 'play-circle',
      isPrimary: true,
    },
    {
      key: 'ai',
      label: t('tabs.coach'),
      icon: 'sparkles-outline',
      activeIcon: 'sparkles',
      badge: pendingProposals.length,
    },
    {
      key: 'settings',
      label: t('tabs.settings'),
      icon: 'settings-outline',
      activeIcon: 'settings',
    },
  ];

  return (
    <View
      style={[
        styles.outerFrame,
        {
          backgroundColor:
            Platform.OS === 'web' ? theme.colors.hudBg : theme.colors.bg,
        },
      ]}
    >
      <SafeAreaView
        edges={['top', 'left', 'right']}
        style={[
          styles.appContainer,
          {
            backgroundColor: theme.colors.bg,
            borderColor: theme.colors.border,
          },
          Platform.OS === 'web' ? styles.webMobileShell : null,
        ]}
      >
        <StatusBar style={themeMode === 'dark' ? 'light' : 'dark'} />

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

        <SafeAreaView
          edges={['bottom']}
          style={[
            styles.tabBarWrapper,
            {
              backgroundColor: theme.colors.tabBarBg,
              borderTopColor: theme.colors.tabBarBorder,
            },
          ]}
        >
          <View style={styles.tabBar}>
            {tabs.map((tab) => {
              const isActive = activeTab === tab.key;
              const tint = isActive ? theme.colors.tabActive : theme.colors.tabInactive;

              if (tab.isPrimary) {
                return (
                  <Pressable
                    key={tab.key}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: isActive }}
                    accessibilityLabel={tab.label}
                    onPress={() => setActiveTab(tab.key)}
                    style={({ pressed }) => [
                      styles.primaryTabSlot,
                      { opacity: pressed ? 0.85 : 1 },
                    ]}
                  >
                    <View
                      style={[
                        styles.primaryTabPill,
                        {
                          backgroundColor: isActive
                            ? theme.colors.accent
                            : theme.colors.accentSoft,
                          borderColor: theme.colors.accent,
                        },
                      ]}
                    >
                      <Ionicons
                        name={isActive ? tab.activeIcon : tab.icon}
                        size={22}
                        color={isActive ? '#FFFFFF' : theme.colors.accent}
                      />
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.primaryTabLabel,
                          {
                            color: isActive ? '#FFFFFF' : theme.colors.accent,
                          },
                        ]}
                      >
                        {tab.label}
                      </Text>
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
                    { opacity: pressed ? 0.75 : 1 },
                  ]}
                >
                  <View style={styles.iconContainer}>
                    <Ionicons
                      name={isActive ? tab.activeIcon : tab.icon}
                      size={21}
                      color={tint}
                    />
                    {tab.badge && tab.badge > 0 ? (
                      <View
                        style={[
                          styles.badgeDot,
                          { backgroundColor: theme.colors.accent },
                        ]}
                      >
                        <Text style={styles.badgeText}>
                          {tab.badge > 9 ? '9+' : String(tab.badge)}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.tabLabel,
                      {
                        color: tint,
                        fontWeight: isActive ? '700' : '500',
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
    maxWidth: 480,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  screenHost: {
    flex: 1,
  },
  tabBarWrapper: {
    borderTopWidth: 1,
  },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: SPACING.xs,
    paddingTop: SPACING.xs,
    paddingBottom: SPACING.xs,
    minHeight: 58,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
    gap: 2,
  },
  iconContainer: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    width: 28,
    height: 24,
  },
  badgeDot: {
    position: 'absolute',
    top: -3,
    right: -6,
    minWidth: 16,
    height: 16,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  tabLabel: {
    fontSize: 10,
    letterSpacing: 0.1,
  },
  primaryTabSlot: {
    flex: 1.15,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  primaryTabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: RADIUS.pill,
    borderWidth: 1.5,
  },
  primaryTabLabel: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
});
