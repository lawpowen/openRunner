import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { AiProviderConfig } from '@openrunner/core';
import { useApp } from '../store/AppContext';
import {
  deleteProviderApiKey,
  hasProviderApiKey,
  isLocalNetworkUrl,
  testProviderConnection,
  type ProviderTestResult,
} from '../services/aiClient';
import { ProviderManagerModal } from '../components/settings/ProviderManagerModal';
import { AndroidGeminiSection } from '../components/settings/AndroidGeminiSection';
import { DataMigrationSection } from '../components/settings/DataMigrationSection';

const HYSTERESIS_OPTIONS = [8, 12, 15, 20] as const;
const COOLDOWN_OPTIONS = [30, 45, 60, 90] as const;

export function SettingsScreen(): React.ReactElement {
  const {
    profile,
    aiProviders,
    activeAiProvider,
    locale,
    unitSystem,
    themeMode,
    theme,
    coachingSettings,
    t,
    setLocale,
    setUnitSystem,
    setThemeMode,
    updateProfile,
    updateCoachingSettings,
    saveAiProvider,
    deleteAiProvider,
  } = useApp();
  const { colors, spacing, radius, typography } = theme;
  const isZh = locale === 'zh-CN';

  // Athlete Profile quick edit state
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [vdotText, setVdotText] = useState(profile.fitnessVdot.toFixed(1));
  const [maxHrText, setMaxHrText] = useState(profile.maxHr ? String(profile.maxHr) : '');
  const [restingHrText, setRestingHrText] = useState(
    profile.restingHr ? String(profile.restingHr) : '',
  );
  const [profileSavedFlash, setProfileSavedFlash] = useState(false);

  // BYO AI Provider state
  const [providerModalVisible, setProviderModalVisible] = useState(false);
  const [editingProvider, setEditingProvider] = useState<AiProviderConfig | null>(null);
  const [keyMap, setKeyMap] = useState<Record<string, boolean>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({});

  useEffect(() => {
    setDisplayName(profile.displayName);
    setVdotText(profile.fitnessVdot.toFixed(1));
    setMaxHrText(profile.maxHr ? String(profile.maxHr) : '');
    setRestingHrText(profile.restingHr ? String(profile.restingHr) : '');
  }, [profile.displayName, profile.fitnessVdot, profile.maxHr, profile.restingHr]);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const entries = await Promise.all(
        aiProviders.map(async (p) => [p.id, await hasProviderApiKey(p.id)] as const),
      );
      if (mounted) {
        setKeyMap(Object.fromEntries(entries));
      }
    })();
    return () => {
      mounted = false;
    };
  }, [aiProviders, providerModalVisible]);

  const handleSaveProfile = async (): Promise<void> => {
    const parsedVdot = Number(vdotText);
    const parsedMaxHr = Number(maxHrText);
    const parsedRestHr = Number(restingHrText);

    await updateProfile({
      displayName: displayName.trim() || profile.displayName,
      fitnessVdot:
        Number.isFinite(parsedVdot) && parsedVdot >= 20 && parsedVdot <= 90
          ? Math.round(parsedVdot * 10) / 10
          : profile.fitnessVdot,
      maxHr:
        Number.isFinite(parsedMaxHr) && parsedMaxHr >= 120 && parsedMaxHr <= 230
          ? Math.round(parsedMaxHr)
          : profile.maxHr,
      restingHr:
        Number.isFinite(parsedRestHr) && parsedRestHr >= 30 && parsedRestHr <= 110
          ? Math.round(parsedRestHr)
          : profile.restingHr,
    });
    setProfileSavedFlash(true);
    setTimeout(() => setProfileSavedFlash(false), 2000);
  };

  const handleTestProvider = async (provider: AiProviderConfig): Promise<void> => {
    setTestingId(provider.id);
    try {
      const result = await testProviderConnection(provider);
      setTestResults((prev) => ({ ...prev, [provider.id]: result }));
    } finally {
      setTestingId(null);
    }
  };

  const handleDeleteProvider = async (providerId: string): Promise<void> => {
    if (aiProviders.length <= 1) return;
    await deleteProviderApiKey(providerId);
    await deleteAiProvider(providerId);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      {/* Top Header */}
      <View
        style={[
          styles.topBar,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
            paddingHorizontal: spacing.lg,
            paddingVertical: spacing.md,
          },
        ]}
      >
        <Text style={[typography.h1, { color: colors.textPrimary }]}>
          {t('settings.title')}
        </Text>
        <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
          {t('common.tagline')}
        </Text>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{
          padding: spacing.lg,
          gap: spacing.lg,
          paddingBottom: 56,
        }}
        keyboardShouldPersistTaps="handled"
      >
        {/* 1. PREFERENCES (Language, Units, Theme) */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderRadius: radius.lg,
              padding: spacing.lg,
            },
            theme.shadows.card,
          ]}
        >
          <View style={styles.sectionHeader}>
            <View style={[styles.iconBadge, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="options-outline" size={18} color={colors.accent} />
            </View>
            <Text style={[typography.h2, { color: colors.textPrimary, marginLeft: 10 }]}>
              {t('settings.preferencesSection')}
            </Text>
          </View>

          {/* Language Toggle */}
          <View style={{ marginTop: spacing.md }}>
            <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 6 }]}>
              {t('settings.language')}
            </Text>
            <View
              style={[
                styles.segmentRow,
                { backgroundColor: colors.surfaceMuted, borderColor: colors.border, borderRadius: radius.sm },
              ]}
            >
              <Pressable
                onPress={() => {
                  void setLocale('en');
                }}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: locale === 'en' ? colors.accent : 'transparent',
                    borderRadius: radius.xs,
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: locale === 'en' ? colors.textInverse : colors.textPrimary },
                  ]}
                >
                  {t('settings.languageEn')}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  void setLocale('zh-CN');
                }}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: locale === 'zh-CN' ? colors.accent : 'transparent',
                    borderRadius: radius.xs,
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: locale === 'zh-CN' ? colors.textInverse : colors.textPrimary },
                  ]}
                >
                  {t('settings.languageZh')}
                </Text>
              </Pressable>
            </View>
          </View>

          {/* Units Toggle */}
          <View style={{ marginTop: spacing.md }}>
            <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 6 }]}>
              {t('settings.units')}
            </Text>
            <View
              style={[
                styles.segmentRow,
                { backgroundColor: colors.surfaceMuted, borderColor: colors.border, borderRadius: radius.sm },
              ]}
            >
              <Pressable
                onPress={() => {
                  void setUnitSystem('metric');
                }}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: unitSystem === 'metric' ? colors.sky : 'transparent',
                    borderRadius: radius.xs,
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: unitSystem === 'metric' ? colors.textInverse : colors.textPrimary },
                  ]}
                >
                  {t('settings.unitsMetric')}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  void setUnitSystem('imperial');
                }}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: unitSystem === 'imperial' ? colors.sky : 'transparent',
                    borderRadius: radius.xs,
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: unitSystem === 'imperial' ? colors.textInverse : colors.textPrimary },
                  ]}
                >
                  {t('settings.unitsImperial')}
                </Text>
              </Pressable>
            </View>
          </View>

          {/* Theme Toggle */}
          <View style={{ marginTop: spacing.md }}>
            <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 6 }]}>
              {t('settings.theme')}
            </Text>
            <View
              style={[
                styles.segmentRow,
                { backgroundColor: colors.surfaceMuted, borderColor: colors.border, borderRadius: radius.sm },
              ]}
            >
              <Pressable
                onPress={() => setThemeMode('dark')}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: themeMode === 'dark' ? colors.surface : 'transparent',
                    borderWidth: themeMode === 'dark' ? 1 : 0,
                    borderColor: colors.borderStrong,
                    borderRadius: radius.xs,
                  },
                ]}
              >
                <Ionicons
                  name="moon-outline"
                  size={14}
                  color={themeMode === 'dark' ? colors.accent : colors.textSecondary}
                />
                <Text
                  style={[
                    typography.captionStrong,
                    {
                      color: themeMode === 'dark' ? colors.textPrimary : colors.textSecondary,
                      marginLeft: 6,
                    },
                  ]}
                >
                  {isZh ? '深色模式' : 'Dark'}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setThemeMode('light')}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: themeMode === 'light' ? colors.surface : 'transparent',
                    borderWidth: themeMode === 'light' ? 1 : 0,
                    borderColor: colors.borderStrong,
                    borderRadius: radius.xs,
                  },
                ]}
              >
                <Ionicons
                  name="sunny-outline"
                  size={14}
                  color={themeMode === 'light' ? colors.accent : colors.textSecondary}
                />
                <Text
                  style={[
                    typography.captionStrong,
                    {
                      color: themeMode === 'light' ? colors.textPrimary : colors.textSecondary,
                      marginLeft: 6,
                    },
                  ]}
                >
                  {isZh ? '浅色模式' : 'Light'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>

        {/* 2. LIVE COACHING & GPS PREFERENCES */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderRadius: radius.lg,
              padding: spacing.lg,
            },
            theme.shadows.card,
          ]}
        >
          <View style={styles.sectionHeader}>
            <View style={[styles.iconBadge, { backgroundColor: colors.skySoft }]}>
              <Ionicons name="volume-high-outline" size={18} color={colors.sky} />
            </View>
            <Text style={[typography.h2, { color: colors.textPrimary, marginLeft: 10 }]}>
              {t('settings.coachingSection')}
            </Text>
          </View>

          <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
            {(
              [
                {
                  key: 'autoPause' as const,
                  label: t('settings.autoPause'),
                  desc: isZh ? '速度低于 0.7 m/s 持续 3 秒时自动暂停移动计时' : 'Pause moving timer when stopped at lights',
                },
                {
                  key: 'useGapAlerts' as const,
                  label: t('settings.gapAlerts'),
                  desc: isZh ? '上坡时使用坡度调整配速评估，减少误报过慢' : 'Evaluate hills using Grade Adjusted Pace',
                },
                {
                  key: 'voiceEnabled' as const,
                  label: t('settings.voiceCoach'),
                  desc: isZh ? '分段倒计时与超区配速语音播报' : 'Spoken interval countdowns & zone coaching',
                },
                {
                  key: 'hapticsEnabled' as const,
                  label: t('settings.hapticCues'),
                  desc: isZh ? '切换课表分段或配速提醒时震动反馈' : 'Tactile vibrations on step transitions & alerts',
                },
              ] as const
            ).map((row) => (
              <View
                key={row.key}
                style={[
                  styles.switchItem,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderColor: colors.border,
                    borderRadius: radius.sm,
                  },
                ]}
              >
                <View style={{ flex: 1, marginRight: 12 }}>
                  <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                    {row.label}
                  </Text>
                  <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
                    {row.desc}
                  </Text>
                </View>
                <Switch
                  value={coachingSettings[row.key]}
                  onValueChange={(val) => updateCoachingSettings({ [row.key]: val })}
                  trackColor={{ false: colors.border, true: colors.accent }}
                  thumbColor={colors.textPrimary}
                />
              </View>
            ))}

            {/* Out-of-zone hysteresis selector */}
            <View
              style={[
                styles.pillSelectorBox,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderColor: colors.border,
                  borderRadius: radius.sm,
                },
              ]}
            >
              <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
                {t('settings.outOfZoneDuration', {
                  sec: coachingSettings.outOfZoneDurationSec,
                })}
              </Text>
              <View style={styles.optionRow}>
                {HYSTERESIS_OPTIONS.map((sec) => {
                  const selected = coachingSettings.outOfZoneDurationSec === sec;
                  return (
                    <Pressable
                      key={sec}
                      onPress={() => updateCoachingSettings({ outOfZoneDurationSec: sec })}
                      style={[
                        styles.optionChip,
                        {
                          backgroundColor: selected ? colors.accent : colors.surface,
                          borderColor: selected ? colors.accent : colors.borderStrong,
                          borderRadius: radius.xs,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.monoStrong,
                          {
                            color: selected ? colors.textInverse : colors.textPrimary,
                            fontSize: 12,
                          },
                        ]}
                      >
                        {sec}s
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Alert Cooldown selector */}
            <View
              style={[
                styles.pillSelectorBox,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderColor: colors.border,
                  borderRadius: radius.sm,
                },
              ]}
            >
              <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
                {t('settings.alertCooldown', { sec: coachingSettings.alertCooldownSec })}
              </Text>
              <View style={styles.optionRow}>
                {COOLDOWN_OPTIONS.map((sec) => {
                  const selected = coachingSettings.alertCooldownSec === sec;
                  return (
                    <Pressable
                      key={sec}
                      onPress={() => updateCoachingSettings({ alertCooldownSec: sec })}
                      style={[
                        styles.optionChip,
                        {
                          backgroundColor: selected ? colors.sky : colors.surface,
                          borderColor: selected ? colors.sky : colors.borderStrong,
                          borderRadius: radius.xs,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.monoStrong,
                          {
                            color: selected ? colors.textInverse : colors.textPrimary,
                            fontSize: 12,
                          },
                        ]}
                      >
                        {sec}s
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>
        </View>

        {/* 3. ATHLETE PROFILE QUICK ANCHOR */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderRadius: radius.lg,
              padding: spacing.lg,
            },
            theme.shadows.card,
          ]}
        >
          <View style={styles.sectionHeaderBetween}>
            <View style={styles.sectionHeader}>
              <View style={[styles.iconBadge, { backgroundColor: colors.emeraldSoft }]}>
                <Ionicons name="person-outline" size={18} color={colors.emerald} />
              </View>
              <Text style={[typography.h2, { color: colors.textPrimary, marginLeft: 10 }]}>
                {t('settings.profileSection')}
              </Text>
            </View>
            <Pressable
              onPress={() => {
                void handleSaveProfile();
              }}
              style={({ pressed }) => [
                styles.smallSaveBtn,
                {
                  backgroundColor: profileSavedFlash
                    ? colors.emerald
                    : pressed
                      ? colors.accentPressed
                      : colors.accent,
                  borderRadius: radius.sm,
                },
              ]}
            >
              <Text style={[typography.captionStrong, { color: colors.textInverse }]}>
                {profileSavedFlash ? t('common.done') : t('common.save')}
              </Text>
            </Pressable>
          </View>

          <View style={[styles.profileGrid, { marginTop: spacing.md }]}>
            <View style={{ flex: 2 }}>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 4 }]}>
                {t('settings.displayName')}
              </Text>
              <TextInput
                value={displayName}
                onChangeText={setDisplayName}
                style={[
                  styles.profileInput,
                  typography.body,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderColor: colors.border,
                    color: colors.textPrimary,
                    borderRadius: radius.sm,
                  },
                ]}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 4 }]}>
                VDOT
              </Text>
              <TextInput
                value={vdotText}
                onChangeText={setVdotText}
                keyboardType="decimal-pad"
                style={[
                  styles.profileInput,
                  typography.monoStrong,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderColor: colors.border,
                    color: colors.textPrimary,
                    borderRadius: radius.sm,
                  },
                ]}
              />
            </View>
          </View>

          <View style={[styles.profileGrid, { marginTop: spacing.sm }]}>
            <View style={{ flex: 1 }}>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 4 }]}>
                {t('settings.maxHr')}
              </Text>
              <TextInput
                value={maxHrText}
                onChangeText={setMaxHrText}
                keyboardType="number-pad"
                placeholder="190"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.profileInput,
                  typography.mono,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderColor: colors.border,
                    color: colors.textPrimary,
                    borderRadius: radius.sm,
                  },
                ]}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 4 }]}>
                {t('settings.restingHr')}
              </Text>
              <TextInput
                value={restingHrText}
                onChangeText={setRestingHrText}
                keyboardType="number-pad"
                placeholder="50"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.profileInput,
                  typography.mono,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderColor: colors.border,
                    color: colors.textPrimary,
                    borderRadius: radius.sm,
                  },
                ]}
              />
            </View>
          </View>
        </View>

        {/* 4. BYO AI PROVIDERS MANAGER */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderRadius: radius.lg,
              padding: spacing.lg,
            },
            theme.shadows.card,
          ]}
        >
          <View style={styles.sectionHeaderBetween}>
            <View style={styles.sectionHeader}>
              <View style={[styles.iconBadge, { backgroundColor: colors.amberSoft }]}>
                <Ionicons name="hardware-chip-outline" size={18} color={colors.amber} />
              </View>
              <View style={{ marginLeft: 10 }}>
                <Text style={[typography.h2, { color: colors.textPrimary }]}>
                  {isZh ? 'BYO AI 模型接口管理' : 'BYO AI Providers'}
                </Text>
                <Text style={[typography.caption, { color: colors.textSecondary }]}>
                  {isZh
                    ? '支持 Ollama 局域网 / OpenAI / Claude / Gemini / 自定义 Agent'
                    : 'Ollama LAN, LM Studio, OpenAI, Claude, Gemini & Agents'}
                </Text>
              </View>
            </View>
          </View>

          <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
            {aiProviders.map((provider) => {
              const isSelected = activeAiProvider?.id === provider.id;
              const hasKey = Boolean(keyMap[provider.id]);
              const isLan =
                provider.providerType === 'openai_compat' &&
                isLocalNetworkUrl(provider.baseUrl);
              const result = testResults[provider.id];

              return (
                <View
                  key={provider.id}
                  style={[
                    styles.providerCard,
                    {
                      backgroundColor: colors.surfaceMuted,
                      borderColor: isSelected ? colors.accent : colors.border,
                      borderRadius: radius.md,
                    },
                  ]}
                >
                  <Pressable
                    onPress={() => {
                      void saveAiProvider({ ...provider, isDefault: true });
                    }}
                    style={styles.providerTopRow}
                  >
                    <Ionicons
                      name={isSelected ? 'radio-button-on' : 'radio-button-off'}
                      size={20}
                      color={isSelected ? colors.accent : colors.textMuted}
                    />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <View style={styles.providerTitleLine}>
                        <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                          {provider.name}
                        </Text>
                        {isSelected ? (
                          <View
                            style={[
                              styles.statusBadge,
                              { backgroundColor: colors.accentSoft },
                            ]}
                          >
                            <Text style={[typography.micro, { color: colors.accentText }]}>
                              {t('coach.defaultBadge')}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text
                        numberOfLines={1}
                        style={[typography.mono, { color: colors.textSecondary, fontSize: 11, marginTop: 2 }]}
                      >
                        {provider.modelId} · {provider.baseUrl}
                      </Text>
                    </View>
                  </Pressable>

                  {/* Status + Action Buttons */}
                  <View style={styles.providerFooterRow}>
                    <View
                      style={[
                        styles.statusBadge,
                        {
                          backgroundColor:
                            hasKey || isLan ? colors.emeraldSoft : colors.amberSoft,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.micro,
                          { color: hasKey || isLan ? colors.emerald : colors.amber },
                        ]}
                      >
                        {isLan
                          ? 'LAN Local'
                          : hasKey
                            ? isZh
                              ? '已配置 Key'
                              : 'Key Saved'
                            : isZh
                              ? '离线演示模式'
                              : 'Offline Mock'}
                      </Text>
                    </View>

                    <View style={styles.providerActions}>
                      <Pressable
                        onPress={() => {
                          void handleTestProvider(provider);
                        }}
                        disabled={testingId === provider.id}
                        style={[
                          styles.miniBtn,
                          { borderColor: colors.sky, borderRadius: radius.xs },
                        ]}
                      >
                        {testingId === provider.id ? (
                          <ActivityIndicator size="small" color={colors.sky} />
                        ) : (
                          <Text style={[typography.micro, { color: colors.sky }]}>
                            {t('coach.testConnection')}
                          </Text>
                        )}
                      </Pressable>

                      <Pressable
                        onPress={() => {
                          setEditingProvider(provider);
                          setProviderModalVisible(true);
                        }}
                        style={[
                          styles.miniBtn,
                          { borderColor: colors.borderStrong, borderRadius: radius.xs },
                        ]}
                      >
                        <Text style={[typography.micro, { color: colors.textPrimary }]}>
                          {t('common.edit')}
                        </Text>
                      </Pressable>

                      {aiProviders.length > 1 ? (
                        <Pressable
                          onPress={() => {
                            void handleDeleteProvider(provider.id);
                          }}
                          hitSlop={6}
                          style={styles.deleteIconBtn}
                        >
                          <Ionicons name="trash-outline" size={16} color={colors.danger} />
                        </Pressable>
                      ) : null}
                    </View>
                  </View>

                  {result ? (
                    <View
                      style={[
                        styles.testResultLine,
                        {
                          backgroundColor: result.ok ? colors.emeraldSoft : colors.dangerSoft,
                          borderRadius: radius.xs,
                          marginTop: 8,
                        },
                      ]}
                    >
                      <Ionicons
                        name={result.ok ? 'checkmark-circle' : 'close-circle'}
                        size={14}
                        color={result.ok ? colors.emerald : colors.danger}
                      />
                      <Text
                        style={[
                          typography.micro,
                          {
                            color: result.ok ? colors.emerald : colors.danger,
                            marginLeft: 6,
                            flex: 1,
                          },
                        ]}
                      >
                        {result.ok
                          ? `${result.message} (${result.latencyMs}ms)`
                          : result.message}
                      </Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>

          {/* Add Provider CTA */}
          <Pressable
            onPress={() => {
              setEditingProvider(null);
              setProviderModalVisible(true);
            }}
            style={({ pressed }) => [
              styles.addProviderBtn,
              {
                backgroundColor: pressed ? colors.accentPressed : colors.accent,
                borderRadius: radius.md,
                marginTop: spacing.md,
              },
            ]}
          >
            <Ionicons name="add-circle-outline" size={18} color={colors.textInverse} />
            <Text style={[typography.bodyStrong, { color: colors.textInverse, marginLeft: 8 }]}>
              {t('coach.addProvider')}
            </Text>
          </Pressable>
        </View>

        {/* 5. ANDROID GEMINI APPFUNCTIONS & DEEP LINKS */}
        <AndroidGeminiSection />

        {/* 6. DATA OWNERSHIP & MIGRATION */}
        <DataMigrationSection />

        {/* Footer */}
        <View style={styles.footerNote}>
          <Ionicons name="lock-closed-outline" size={13} color={colors.textMuted} />
          <Text style={[typography.micro, { color: colors.textMuted, marginLeft: 6 }]}>
            {t('settings.localFirstNote')}
          </Text>
        </View>
      </ScrollView>

      {/* Add / Edit Provider Modal */}
      <ProviderManagerModal
        visible={providerModalVisible}
        editingProvider={editingProvider}
        onClose={() => setProviderModalVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topBar: {
    borderBottomWidth: 1,
  },
  scroll: {
    flex: 1,
  },
  card: {
    borderWidth: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sectionHeaderBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  iconBadge: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentRow: {
    flexDirection: 'row',
    borderWidth: 1,
    padding: 3,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: 8,
  },
  switchItem: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  pillSelectorBox: {
    borderWidth: 1,
    padding: 12,
    gap: 8,
  },
  optionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  optionChip: {
    flex: 1,
    borderWidth: 1,
    paddingVertical: 7,
    alignItems: 'center',
  },
  smallSaveBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  profileGrid: {
    flexDirection: 'row',
    gap: 10,
  },
  profileInput: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  providerCard: {
    borderWidth: 1,
    padding: 12,
  },
  providerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  providerTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  providerFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    gap: 8,
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  providerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  miniBtn: {
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 5,
    minWidth: 52,
    alignItems: 'center',
  },
  deleteIconBtn: {
    padding: 4,
  },
  testResultLine: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  addProviderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  footerNote: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
  },
});
