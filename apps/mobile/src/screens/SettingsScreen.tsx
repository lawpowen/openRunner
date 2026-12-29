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
import { THEME_SKINS } from '../theme/tokens';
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
    skinId,
    theme,
    coachingSettings,
    t,
    setLocale,
    setUnitSystem,
    setSkinId,
    updateProfile,
    updateCoachingSettings,
    saveAiProvider,
    deleteAiProvider,
  } = useApp();
  const { colors, surface, spacing, typography } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const accentSoftFg = isZine ? colors.textPrimary : colors.accent;
  const amberSoftFg = isZine ? colors.textPrimary : colors.amber;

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

  const activeSkinMeta = THEME_SKINS.find((s) => s.id === skinId) ?? THEME_SKINS[0]!;
  const getSwitchThumb = (on: boolean): string =>
    theme.mode === 'dark' ? (on ? '#09090B' : '#E4E4E7') : '#FFFFFF';

  const coachingToggles = [
    {
      key: 'autoPause' as const,
      label: t('settings.autoPause'),
      desc: isZh
        ? '速度低于 0.7 m/s 持续 3 秒时自动暂停移动计时'
        : 'Pause moving timer when stopped at lights',
    },
    {
      key: 'useGapAlerts' as const,
      label: t('settings.gapAlerts'),
      desc: isZh
        ? '上坡时使用坡度调整配速评估，减少误报过慢'
        : 'Evaluate hills using Grade Adjusted Pace',
    },
    {
      key: 'voiceEnabled' as const,
      label: t('settings.voiceCoach'),
      desc: isZh
        ? '分段倒计时与超区配速语音播报'
        : 'Spoken interval countdowns & zone coaching',
    },
    {
      key: 'hapticsEnabled' as const,
      label: t('settings.hapticCues'),
      desc: isZh
        ? '切换课表分段或配速提醒时震动反馈'
        : 'Tactile vibrations on step transitions & alerts',
    },
  ] as const;

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      {/* Clean Page Header */}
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
        {/* 1. PROMINENT 5-SKIN VISUAL SWITCHER */}
        <View style={[surface.cardStyle, { padding: spacing.lg }]}>
          <View style={styles.sectionHeaderBetween}>
            <View style={styles.sectionHeader}>
              <View
                style={[
                  styles.iconBadge,
                  { backgroundColor: colors.accentSoft, borderRadius: surface.buttonRadius },
                ]}
              >
                <Ionicons name="color-palette-outline" size={18} color={accentSoftFg} />
              </View>
              <View style={{ marginLeft: 10 }}>
                <Text style={[typography.h2, { color: colors.textPrimary }]}>
                  {isZh ? '界面风格' : 'Visual Style'}
                </Text>
                <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 1 }]}>
                  {isZh
                    ? `当前：${activeSkinMeta.code} ${activeSkinMeta.nameZh}`
                    : `Active: ${activeSkinMeta.code} ${activeSkinMeta.nameEn}`}
                </Text>
              </View>
            </View>
            <View
              style={[
                styles.skinCountPill,
                surface.subtleWellStyle,
                { borderRadius: surface.pillRadius },
              ]}
            >
              <Text style={[typography.monoStrong, { color: colors.textSecondary, fontSize: 11 }]}>
                {THEME_SKINS.length} SKINS
              </Text>
            </View>
          </View>

          <View style={[styles.skinGrid, { marginTop: spacing.md }]}>
            {THEME_SKINS.map((skin) => {
              const isActive = skin.id === skinId;
              return (
                <Pressable
                  key={skin.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isActive }}
                  onPress={() => setSkinId(skin.id)}
                  style={({ pressed }) => [
                    styles.skinCard,
                    surface.subtleWellStyle,
                    {
                      backgroundColor: isActive
                        ? isZine
                          ? colors.accentSoft
                          : colors.surfaceElevated
                        : surface.subtleWellStyle.backgroundColor,
                      borderColor: isActive
                        ? isZine
                          ? colors.textPrimary
                          : colors.accent
                        : surface.subtleWellStyle.borderColor ?? colors.border,
                      borderWidth: isActive ? 2 : StyleSheet.hairlineWidth,
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <View style={styles.skinCardTop}>
                    <View
                      style={[
                        styles.skinCodeBadge,
                        {
                          backgroundColor: isActive ? colors.accent : colors.surface,
                          borderRadius: surface.pillRadius,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.monoStrong,
                          {
                            color: isActive ? colors.accentText : colors.textSecondary,
                            fontSize: 10,
                          },
                        ]}
                      >
                        {skin.code}
                      </Text>
                    </View>

                    {isActive ? (
                      <Ionicons
                        name="checkmark-circle"
                        size={17}
                        color={isZine ? colors.textPrimary : colors.accent}
                      />
                    ) : (
                      <Text style={[typography.micro, { color: colors.textMuted, fontSize: 9 }]}>
                        {skin.mode === 'dark' ? (skin.id === 'volt' ? 'OLED' : 'DARK') : 'DAY'}
                      </Text>
                    )}
                  </View>

                  {/* Live 4-color swatch dots */}
                  <View style={styles.swatchRow}>
                    {skin.swatches.map((hex, i) => (
                      <View
                        key={`${skin.id}-sw-${i}`}
                        style={[
                          styles.swatchDot,
                          {
                            backgroundColor: hex,
                            borderColor:
                              theme.mode === 'dark'
                                ? 'rgba(255,255,255,0.28)'
                                : 'rgba(15,23,42,0.18)',
                          },
                        ]}
                      />
                    ))}
                  </View>

                  <Text
                    numberOfLines={1}
                    style={[
                      typography.captionStrong,
                      {
                        color: colors.textPrimary,
                        marginTop: 8,
                      },
                    ]}
                  >
                    {isZh ? skin.nameZh : skin.nameEn}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* 2. APP PREFERENCES (Language & Units — clean hairline grouped rows) */}
        <View style={[surface.cardStyle, { paddingHorizontal: spacing.lg, paddingVertical: spacing.md }]}>
          <View style={[styles.sectionHeader, { paddingBottom: spacing.sm }]}>
            <View
              style={[
                styles.iconBadge,
                { backgroundColor: colors.skySoft, borderRadius: surface.buttonRadius },
              ]}
            >
              <Ionicons name="options-outline" size={18} color={colors.sky} />
            </View>
            <Text style={[typography.h2, { color: colors.textPrimary, marginLeft: 10 }]}>
              {t('settings.preferencesSection')}
            </Text>
          </View>

          {/* Language Row */}
          <View
            style={[
              styles.groupedBlockRow,
              { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
            ]}
          >
            <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 8 }]}>
              {t('settings.language')}
            </Text>
            <View style={[styles.segmentTrack, surface.subtleWellStyle]}>
              <Pressable
                onPress={() => {
                  void setLocale('en');
                }}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: locale === 'en' ? colors.accent : 'transparent',
                    borderRadius: Math.max(4, surface.buttonRadius - 3),
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: locale === 'en' ? colors.accentText : colors.textPrimary },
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
                    borderRadius: Math.max(4, surface.buttonRadius - 3),
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: locale === 'zh-CN' ? colors.accentText : colors.textPrimary },
                  ]}
                >
                  {t('settings.languageZh')}
                </Text>
              </Pressable>
            </View>
          </View>

          {/* Units Row */}
          <View
            style={[
              styles.groupedBlockRow,
              { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingBottom: 4 },
            ]}
          >
            <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 8 }]}>
              {t('settings.units')}
            </Text>
            <View style={[styles.segmentTrack, surface.subtleWellStyle]}>
              <Pressable
                onPress={() => {
                  void setUnitSystem('metric');
                }}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: unitSystem === 'metric' ? colors.accent : 'transparent',
                    borderRadius: Math.max(4, surface.buttonRadius - 3),
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: unitSystem === 'metric' ? colors.accentText : colors.textPrimary },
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
                    backgroundColor: unitSystem === 'imperial' ? colors.accent : 'transparent',
                    borderRadius: Math.max(4, surface.buttonRadius - 3),
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: unitSystem === 'imperial' ? colors.accentText : colors.textPrimary },
                  ]}
                >
                  {t('settings.unitsImperial')}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>

        {/* 3. LIVE COACHING & GPS PREFERENCES (clean hairline rows, zero nested boxes) */}
        <View style={[surface.cardStyle, { paddingHorizontal: spacing.lg, paddingVertical: spacing.md }]}>
          <View style={[styles.sectionHeader, { paddingBottom: spacing.sm }]}>
            <View
              style={[
                styles.iconBadge,
                { backgroundColor: colors.skySoft, borderRadius: surface.buttonRadius },
              ]}
            >
              <Ionicons name="volume-high-outline" size={18} color={colors.sky} />
            </View>
            <Text style={[typography.h2, { color: colors.textPrimary, marginLeft: 10 }]}>
              {t('settings.coachingSection')}
            </Text>
          </View>

          {coachingToggles.map((row) => {
            const val = coachingSettings[row.key];
            return (
              <View
                key={row.key}
                style={[
                  styles.switchRow,
                  { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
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
                  value={val}
                  onValueChange={(next) => updateCoachingSettings({ [row.key]: next })}
                  trackColor={{ false: colors.borderStrong, true: colors.accent }}
                  thumbColor={getSwitchThumb(val)}
                />
              </View>
            );
          })}

          {/* Out-of-zone hysteresis selector */}
          <View
            style={[
              styles.groupedBlockRow,
              { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
            ]}
          >
            <Text style={[typography.captionStrong, { color: colors.textPrimary, marginBottom: 8 }]}>
              {t('settings.outOfZoneDuration', {
                sec: coachingSettings.outOfZoneDurationSec,
              })}
            </Text>
            <View style={[styles.segmentTrack, surface.subtleWellStyle]}>
              {HYSTERESIS_OPTIONS.map((sec) => {
                const selected = coachingSettings.outOfZoneDurationSec === sec;
                return (
                  <Pressable
                    key={sec}
                    onPress={() => updateCoachingSettings({ outOfZoneDurationSec: sec })}
                    style={[
                      styles.segmentBtn,
                      {
                        backgroundColor: selected ? colors.accent : 'transparent',
                        borderRadius: Math.max(4, surface.buttonRadius - 3),
                      },
                    ]}
                  >
                    <Text
                      style={[
                        typography.monoStrong,
                        {
                          color: selected ? colors.accentText : colors.textPrimary,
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
              styles.groupedBlockRow,
              { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingBottom: 4 },
            ]}
          >
            <Text style={[typography.captionStrong, { color: colors.textPrimary, marginBottom: 8 }]}>
              {t('settings.alertCooldown', { sec: coachingSettings.alertCooldownSec })}
            </Text>
            <View style={[styles.segmentTrack, surface.subtleWellStyle]}>
              {COOLDOWN_OPTIONS.map((sec) => {
                const selected = coachingSettings.alertCooldownSec === sec;
                return (
                  <Pressable
                    key={sec}
                    onPress={() => updateCoachingSettings({ alertCooldownSec: sec })}
                    style={[
                      styles.segmentBtn,
                      {
                        backgroundColor: selected ? colors.sky : 'transparent',
                        borderRadius: Math.max(4, surface.buttonRadius - 3),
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

        {/* 4. ATHLETE PROFILE QUICK ANCHOR */}
        <View style={[surface.cardStyle, { padding: spacing.lg }]}>
          <View style={styles.sectionHeaderBetween}>
            <View style={styles.sectionHeader}>
              <View
                style={[
                  styles.iconBadge,
                  { backgroundColor: colors.emeraldSoft, borderRadius: surface.buttonRadius },
                ]}
              >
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
                  borderRadius: surface.pillRadius,
                },
              ]}
            >
              <Text
                style={[
                  typography.captionStrong,
                  { color: profileSavedFlash ? colors.textInverse : colors.accentText },
                ]}
              >
                {profileSavedFlash ? t('common.done') : t('common.save')}
              </Text>
            </Pressable>
          </View>

          <View style={[styles.profileGrid, { marginTop: spacing.md }]}>
            <View style={{ flex: 2 }}>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 5 }]}>
                {t('settings.displayName')}
              </Text>
              <TextInput
                value={displayName}
                onChangeText={setDisplayName}
                style={[
                  styles.profileInput,
                  surface.subtleWellStyle,
                  typography.body,
                  { color: colors.textPrimary },
                ]}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 5 }]}>
                VDOT
              </Text>
              <TextInput
                value={vdotText}
                onChangeText={setVdotText}
                keyboardType="decimal-pad"
                style={[
                  styles.profileInput,
                  surface.subtleWellStyle,
                  typography.monoStrong,
                  { color: colors.textPrimary },
                ]}
              />
            </View>
          </View>

          <View style={[styles.profileGrid, { marginTop: spacing.sm }]}>
            <View style={{ flex: 1 }}>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 5 }]}>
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
                  surface.subtleWellStyle,
                  typography.mono,
                  { color: colors.textPrimary },
                ]}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 5 }]}>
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
                  surface.subtleWellStyle,
                  typography.mono,
                  { color: colors.textPrimary },
                ]}
              />
            </View>
          </View>
        </View>

        {/* 5. BYO AI PROVIDERS MANAGER (grouped hairline rows) */}
        <View style={[surface.cardStyle, { padding: spacing.lg }]}>
          <View style={styles.sectionHeader}>
            <View
              style={[
                styles.iconBadge,
                { backgroundColor: colors.amberSoft, borderRadius: surface.buttonRadius },
              ]}
            >
              <Ionicons name="hardware-chip-outline" size={18} color={amberSoftFg} />
            </View>
            <View style={{ marginLeft: 10, flex: 1 }}>
              <Text style={[typography.h2, { color: colors.textPrimary }]}>
                {isZh ? 'BYO AI 模型接口管理' : 'BYO AI Providers'}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 1 }]}>
                {isZh
                  ? '支持 Ollama 局域网 / OpenAI / Claude / Gemini / 自定义 Agent'
                  : 'Ollama LAN, LM Studio, OpenAI, Claude, Gemini & Agents'}
              </Text>
            </View>
          </View>

          <View style={{ marginTop: spacing.sm }}>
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
                    styles.providerRow,
                    { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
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
                              {
                                backgroundColor: colors.accentSoft,
                                borderRadius: surface.pillRadius,
                              },
                            ]}
                          >
                            <Text style={[typography.micro, { color: accentSoftFg }]}>
                              {t('coach.defaultBadge')}
                            </Text>
                          </View>
                        ) : null}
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
                  </Pressable>

                  {/* Status + Compact Actions */}
                  <View style={styles.providerFooterRow}>
                    <View
                      style={[
                        styles.statusBadge,
                        {
                          backgroundColor:
                            hasKey || isLan ? colors.emeraldSoft : colors.amberSoft,
                          borderRadius: surface.pillRadius,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.micro,
                          { color: hasKey || isLan ? colors.emerald : amberSoftFg },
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
                        style={({ pressed }) => [
                          styles.miniBtn,
                          surface.subtleWellStyle,
                          {
                            borderRadius: surface.pillRadius,
                            opacity: pressed ? 0.72 : 1,
                          },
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
                        style={({ pressed }) => [
                          styles.miniBtn,
                          surface.subtleWellStyle,
                          {
                            borderRadius: surface.pillRadius,
                            opacity: pressed ? 0.72 : 1,
                          },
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
                          borderRadius: surface.buttonRadius,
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
                borderRadius: surface.buttonRadius,
                marginTop: spacing.md,
              },
            ]}
          >
            <Ionicons name="add-circle-outline" size={18} color={colors.accentText} />
            <Text style={[typography.bodyStrong, { color: colors.accentText, marginLeft: 8 }]}>
              {t('coach.addProvider')}
            </Text>
          </Pressable>
        </View>

        {/* 6. ANDROID GEMINI APPFUNCTIONS & DEEP LINKS */}
        <AndroidGeminiSection />

        {/* 7. DATA OWNERSHIP & MIGRATION */}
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
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  scroll: {
    flex: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sectionHeaderBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  iconBadge: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skinCountPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  skinGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  skinCard: {
    width: '48%',
    flexGrow: 1,
    padding: 11,
  },
  skinCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  skinCodeBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  swatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
  },
  swatchDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  groupedBlockRow: {
    paddingVertical: 12,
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
    paddingHorizontal: 8,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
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
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  providerRow: {
    paddingVertical: 12,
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
    marginLeft: 30,
    gap: 8,
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  providerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  miniBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    minWidth: 50,
    alignItems: 'center',
  },
  deleteIconBtn: {
    padding: 4,
  },
  testResultLine: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 9,
    paddingVertical: 7,
    marginLeft: 30,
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
