import React, { useEffect, useState } from 'react';
import {
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useApp } from '../store/AppContext';
import { THEME_SKINS } from '../theme/tokens';
import { ProviderManagerModal } from '../components/settings/ProviderManagerModal';
import { AndroidGeminiSection } from '../components/settings/AndroidGeminiSection';
import { SelfHostedSyncSection } from '../components/settings/SelfHostedSyncSection';
import { DataMigrationSection } from '../components/settings/DataMigrationSection';
import { AppIconPickerCard } from '../components/settings/AppIconPickerCard';
import {
  audioCoach,
  inferLocaleFromVoice,
  listAvailableSystemVoices,
  VOICE_TIMBRE_PRESETS,
  type SystemTtsVoice,
} from '../services/audioCoach';
import {
  getBackgroundRunReadiness,
  openBatteryOptimizationSettings,
  requestNotificationPermission,
  type BackgroundRunReadiness,
} from '../services/runKeepAlive';
import { requestGpsPermissions } from '../services/gpsTracker';
import type { Locale, PaceSmoothingProfile } from '@openrunner/core';

const HYSTERESIS_OPTIONS = [8, 12, 15, 20] as const;
const COOLDOWN_OPTIONS = [30, 45, 60, 90] as const;

export function SettingsScreen(): React.ReactElement {
  const {
    profile,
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
  } = useApp();
  const { colors, surface, typography } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;
  const pillRadius = isZine || isChrono ? 6 : 8;
  const blockRadius = isZine || isChrono ? 6 : 10;

  const [showAllSkins, setShowAllSkins] = useState(false);
  const [providerModalVisible, setProviderModalVisible] = useState(false);
  const [coachingExpanded, setCoachingExpanded] = useState(false);
  const [paceEngineExpanded, setPaceEngineExpanded] = useState(false);
  const [voicePickerExpanded, setVoicePickerExpanded] = useState(false);
  const [systemVoices, setSystemVoices] = useState<SystemTtsVoice[]>([]);
  const [voicesLoaded, setVoicesLoaded] = useState(false);
  const [previewingLabel, setPreviewingLabel] = useState<string | null>(null);
  const [profileExpanded, setProfileExpanded] = useState(false);
  const [bgReadiness, setBgReadiness] = useState<BackgroundRunReadiness | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    let active = true;
    const refresh = () => {
      void getBackgroundRunReadiness().then((state) => {
        if (active) setBgReadiness(state);
      });
    };
    refresh();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') refresh();
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  const effectiveVoiceLocale: Locale =
    coachingSettings.voiceLocale === 'zh-CN' || coachingSettings.voiceLocale === 'en'
      ? coachingSettings.voiceLocale
      : coachingSettings.voiceLanguage || coachingSettings.voiceIdentifier
        ? inferLocaleFromVoice(
            coachingSettings.voiceLanguage,
            coachingSettings.voiceIdentifier,
            locale,
          )
        : locale;

  useEffect(() => {
    if (!voicePickerExpanded) return;
    let active = true;
    void listAvailableSystemVoices(effectiveVoiceLocale).then((list) => {
      if (!active) return;
      setSystemVoices(list);
      setVoicesLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [voicePickerExpanded, effectiveVoiceLocale]);

  const activeVoicePreset =
    VOICE_TIMBRE_PRESETS.find((p) => p.id === coachingSettings.voicePresetId) ??
    VOICE_TIMBRE_PRESETS[0]!;

  const activeSystemVoiceObj = coachingSettings.voiceIdentifier
    ? systemVoices.find((v) => v.identifier === coachingSettings.voiceIdentifier)
    : undefined;

  const triggerVoicePreview = (
    label: string,
    opts: {
      voiceIdentifier?: string;
      voiceLanguage?: string;
      voiceLocale?: Locale;
      rate: number;
      pitch: number;
    },
  ) => {
    setPreviewingLabel(label);
    const previewVoiceLocale =
      opts.voiceLocale ??
      (opts.voiceLanguage || opts.voiceIdentifier
        ? inferLocaleFromVoice(opts.voiceLanguage, opts.voiceIdentifier, effectiveVoiceLocale)
        : effectiveVoiceLocale);
    void audioCoach.previewVoiceSample({
      locale,
      voiceLocale: previewVoiceLocale,
      voiceIdentifier: opts.voiceIdentifier,
      voiceLanguage: opts.voiceLanguage,
      rate: opts.rate,
      pitch: opts.pitch,
    });
    setTimeout(() => {
      setPreviewingLabel((curr) => (curr === label ? null : curr));
    }, 2600);
  };

  // Athlete Profile inline edit state
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [vdotText, setVdotText] = useState(profile.fitnessVdot.toFixed(1));
  const [maxHrText, setMaxHrText] = useState(profile.maxHr ? String(profile.maxHr) : '');
  const [restingHrText, setRestingHrText] = useState(
    profile.restingHr ? String(profile.restingHr) : '',
  );
  const [profileSavedFlash, setProfileSavedFlash] = useState(false);

  useEffect(() => {
    setDisplayName(profile.displayName);
    setVdotText(profile.fitnessVdot.toFixed(1));
    setMaxHrText(profile.maxHr ? String(profile.maxHr) : '');
    setRestingHrText(profile.restingHr ? String(profile.restingHr) : '');
  }, [profile.displayName, profile.fitnessVdot, profile.maxHr, profile.restingHr]);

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
    setTimeout(() => setProfileSavedFlash(false), 1800);
  };

  const activeSkinMeta = THEME_SKINS.find((s) => s.id === skinId) ?? THEME_SKINS[9]!;

  const providerSummary = (() => {
    if (!activeAiProvider) return isZh ? '未配置' : 'Not configured';
    const shortName = /ollama/i.test(activeAiProvider.name)
      ? isZh
        ? '本地模型'
        : 'Ollama LAN'
      : activeAiProvider.name.length > 14
        ? activeAiProvider.name.slice(0, 14)
        : activeAiProvider.name;
    const shortModel = activeAiProvider.modelId.split(':')[0] ?? activeAiProvider.modelId;
    return `${shortName} · ${shortModel}`;
  })();

  const renderSkinPill = (skin: (typeof THEME_SKINS)[number], gridMode: boolean) => {
    const isActive = skin.id === skinId;
    return (
      <Pressable
        key={skin.id}
        accessibilityRole="button"
        accessibilityState={{ selected: isActive }}
        onPress={() => setSkinId(skin.id)}
        style={({ pressed }) => [
          gridMode ? styles.skinGridPill : styles.skinStripPill,
          {
            backgroundColor: isActive
              ? isZine
                ? colors.accentSoft
                : colors.surfaceMuted
              : 'transparent',
            borderColor: isActive
              ? isZine
                ? '#0D0D0D'
                : colors.accent
              : hairlineColor,
            borderWidth: isActive ? 1.5 : StyleSheet.hairlineWidth,
            borderRadius: pillRadius,
            opacity: pressed ? 0.72 : 1,
          },
        ]}
      >
        <View style={styles.swatchDots}>
          <View
            style={[
              styles.swatchDot,
              {
                backgroundColor: skin.swatches[0],
                borderColor:
                  theme.mode === 'dark'
                    ? 'rgba(255,255,255,0.28)'
                    : 'rgba(15,23,42,0.20)',
              },
            ]}
          />
          <View
            style={[
              styles.swatchDot,
              styles.swatchDotOverlap,
              {
                backgroundColor: skin.swatches[3],
                borderColor:
                  theme.mode === 'dark'
                    ? 'rgba(255,255,255,0.28)'
                    : 'rgba(15,23,42,0.20)',
              },
            ]}
          />
        </View>
        <Text
          style={[
            styles.skinCode,
            {
              color: isActive
                ? isZine
                  ? colors.textPrimary
                  : colors.accent
                : colors.textMuted,
              fontFamily: typography.mono.fontFamily,
            },
          ]}
        >
          {skin.code}
        </Text>
        <Text
          numberOfLines={1}
          style={[
            styles.skinName,
            {
              color: colors.textPrimary,
              fontWeight: isActive ? '700' : '500',
            },
          ]}
        >
          {isZh ? skin.shortZh : skin.shortEn}
        </Text>
      </Pressable>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Compact Editorial Header */}
        <View style={styles.headerBlock}>
          <Text style={[styles.eyebrow, { color: colors.textSecondary }]}>
            {isZh ? '偏好与数据主权' : 'PREFERENCES & DATA'}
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
            {isZh ? '设置' : 'Settings'}
          </Text>
        </View>

        {/* 1. COMPACT 10-SKIN VISUAL STRIP / GRID CARD */}
        <View style={[surface.cardStyle, styles.skinCard]}>
          <View style={styles.skinHeaderRow}>
            <Text style={[styles.skinEyebrow, { color: colors.textSecondary }]}>
              {isZh ? '界面皮肤 · 10 套' : 'VISUAL SKINS · 10'}
            </Text>
            <Pressable
              onPress={() => setShowAllSkins((v) => !v)}
              hitSlop={8}
            >
              <Text style={[styles.skinToggleText, { color: colors.accent }]}>
                {activeSkinMeta.code}{' '}
                {isZh ? activeSkinMeta.shortZh : activeSkinMeta.shortEn}{' '}
                {showAllSkins ? '▴' : '▾'}
              </Text>
            </Pressable>
          </View>

          {showAllSkins ? (
            <View style={styles.skinGrid}>
              {THEME_SKINS.map((skin) => renderSkinPill(skin, true))}
            </View>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.skinStrip}
            >
              {THEME_SKINS.map((skin) => renderSkinPill(skin, false))}
            </ScrollView>
          )}
        </View>

        {/* 1b. DYNAMIC APP ICON PICKER (R6 default + R5, T4, T4D) */}
        <AppIconPickerCard />

        {/* 2. CLEAN GROUPED PREFERENCES CARD (ZERO ICON BOXES, 1px HAIRLINES) */}
        <View style={surface.cardStyle}>
          <View
            style={{
              borderRadius: Math.max(0, surface.cardRadius - surface.cardBorderWidth),
              overflow: 'hidden',
            }}
          >
            {/* Row 1: Language (tap toggles immediately) */}
            <Pressable
              onPress={() => {
                void setLocale(isZh ? 'en' : 'zh-CN');
              }}
              style={({ pressed }) => [
                styles.prefRow,
                { opacity: pressed ? 0.65 : 1 },
              ]}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '界面语言' : 'Language'}
              </Text>
              <Text style={[styles.prefValue, { color: colors.accent }]}>
                {isZh ? '简体中文' : 'English'}
              </Text>
            </Pressable>

            {/* Row 2: Units (tap toggles immediately) */}
            <Pressable
              onPress={() => {
                void setUnitSystem(unitSystem === 'metric' ? 'imperial' : 'metric');
              }}
              style={({ pressed }) => [
                styles.prefRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: hairlineColor,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '距离与配速单位' : 'Units'}
              </Text>
              <Text style={[styles.prefValue, { color: colors.accent }]}>
                {unitSystem === 'metric'
                  ? isZh
                    ? '公制 (分/公里)'
                    : 'Metric (min/km)'
                  : isZh
                    ? '英制 (分/英里)'
                    : 'Imperial (min/mi)'}
              </Text>
            </Pressable>

            {/* Row 3: Active AI Provider (tap opens ProviderManagerModal) */}
            <Pressable
              onPress={() => setProviderModalVisible(true)}
              style={({ pressed }) => [
                styles.prefRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: hairlineColor,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '当前 AI 网关' : 'Active AI Provider'}
              </Text>
              <Text
                numberOfLines={1}
                style={[styles.prefValue, { color: colors.textSecondary, maxWidth: '58%' }]}
              >
                {providerSummary} ›
              </Text>
            </Pressable>

            {/* Row 4: Auto-Pause (tap toggles immediately) */}
            <Pressable
              onPress={() =>
                updateCoachingSettings({ autoPause: !coachingSettings.autoPause })
              }
              style={({ pressed }) => [
                styles.prefRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: hairlineColor,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '红绿灯自动暂停' : 'Auto-Pause'}
              </Text>
              <Text
                style={[
                  styles.prefValue,
                  {
                    color: coachingSettings.autoPause
                      ? colors.textSecondary
                      : colors.textMuted,
                  },
                ]}
              >
                {coachingSettings.autoPause
                  ? isZh
                    ? '开启 · <0.7 m/s'
                    : 'ON · < 0.7 m/s'
                  : isZh
                    ? '关闭'
                    : 'OFF'}
              </Text>
            </Pressable>

            {/* Row 5: GAP-Aware Alerts (tap toggles immediately) */}
            <Pressable
              onPress={() =>
                updateCoachingSettings({ useGapAlerts: !coachingSettings.useGapAlerts })
              }
              style={({ pressed }) => [
                styles.prefRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: hairlineColor,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '坡度配速提醒' : 'GAP-Aware Alerts'}
              </Text>
              <Text
                style={[
                  styles.prefValue,
                  {
                    color: coachingSettings.useGapAlerts
                      ? colors.success
                      : colors.textMuted,
                  },
                ]}
              >
                {coachingSettings.useGapAlerts ? (isZh ? '开启' : 'ON') : isZh ? '关闭' : 'OFF'}
              </Text>
            </Pressable>

            {/* Row 6: Voice Coaching (tap toggles; subtle Tuning link expands haptics/alert timing) */}
            <Pressable
              onPress={() =>
                updateCoachingSettings({ voiceEnabled: !coachingSettings.voiceEnabled })
              }
              style={({ pressed }) => [
                styles.prefRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: hairlineColor,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '语音实时带跑' : 'Voice Coaching'}
              </Text>
              <View style={styles.rightCluster}>
                <Text
                  style={[
                    styles.prefValue,
                    {
                      color: coachingSettings.voiceEnabled
                        ? colors.success
                        : colors.textMuted,
                    },
                  ]}
                >
                  {coachingSettings.voiceEnabled ? (isZh ? '开启' : 'ON') : isZh ? '关闭' : 'OFF'}
                </Text>
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    setCoachingExpanded((v) => !v);
                  }}
                  hitSlop={8}
                >
                  <Text style={[styles.microAction, { color: colors.textMuted }]}>
                    {coachingExpanded ? '▴' : '···'}
                  </Text>
                </Pressable>
              </View>
            </Pressable>

            {/* Optional Expanded Coaching Tuning Sub-Drawer */}
            {coachingExpanded ? (
              <View
                style={[
                  styles.inlineDrawer,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderTopColor: hairlineColor,
                  },
                ]}
              >
                <Pressable
                  onPress={() =>
                    updateCoachingSettings({
                      hapticsEnabled: !coachingSettings.hapticsEnabled,
                    })
                  }
                  style={styles.subInlineRow}
                >
                  <Text style={[styles.subLabel, { color: colors.textPrimary }]}>
                    {t('settings.hapticCues')}
                  </Text>
                  <Text
                    style={[
                      styles.subVal,
                      {
                        color: coachingSettings.hapticsEnabled
                          ? colors.success
                          : colors.textMuted,
                      },
                    ]}
                  >
                    {coachingSettings.hapticsEnabled ? (isZh ? '开启' : 'ON') : isZh ? '关闭' : 'OFF'}
                  </Text>
                </Pressable>

                <View style={styles.tuningBlock}>
                  <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                    {t('settings.outOfZoneDuration', {
                      sec: coachingSettings.outOfZoneDurationSec,
                    })}
                  </Text>
                  <View style={styles.optionRow}>
                    {HYSTERESIS_OPTIONS.map((sec) => {
                      const active = coachingSettings.outOfZoneDurationSec === sec;
                      return (
                        <Pressable
                          key={sec}
                          onPress={() =>
                            updateCoachingSettings({ outOfZoneDurationSec: sec })
                          }
                          style={[
                            styles.optionChip,
                            {
                              backgroundColor: active
                                ? colors.accent
                                : colors.surface,
                              borderRadius: blockRadius,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.optionChipText,
                              {
                                color: active
                                  ? colors.accentText
                                  : colors.textSecondary,
                                fontFamily: typography.mono.fontFamily,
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

                <View style={styles.tuningBlock}>
                  <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                    {t('settings.alertCooldown', {
                      sec: coachingSettings.alertCooldownSec,
                    })}
                  </Text>
                  <View style={styles.optionRow}>
                    {COOLDOWN_OPTIONS.map((sec) => {
                      const active = coachingSettings.alertCooldownSec === sec;
                      return (
                        <Pressable
                          key={sec}
                          onPress={() =>
                            updateCoachingSettings({ alertCooldownSec: sec })
                          }
                          style={[
                            styles.optionChip,
                            {
                              backgroundColor: active
                                ? colors.accent
                                : colors.surface,
                              borderRadius: blockRadius,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.optionChipText,
                              {
                                color: active
                                  ? colors.accentText
                                  : colors.textSecondary,
                                fontFamily: typography.mono.fontFamily,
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
            ) : null}

            {/* Row 6a-2: Real-Time Pace Fusion Engine (GPS+IMU Smoothing Profile & Display Quantization) */}
            <Pressable
              onPress={() => setPaceEngineExpanded((v) => !v)}
              style={({ pressed }) => [
                styles.prefRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: hairlineColor,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '实时配速引擎 (GPS+IMU)' : 'Live Pace Engine'}
              </Text>
              <Text
                numberOfLines={1}
                style={[
                  styles.prefValue,
                  {
                    color: paceEngineExpanded ? colors.accent : colors.textSecondary,
                  },
                ]}
              >
                {coachingSettings.paceSmoothingProfile === 'steady'
                  ? isZh
                    ? '极稳'
                    : 'Steady'
                  : coachingSettings.paceSmoothingProfile === 'responsive'
                    ? isZh
                      ? '灵敏'
                      : 'Fast'
                    : isZh
                      ? '均衡'
                      : 'Balanced'}{' '}
                ·{' '}
                {coachingSettings.paceDisplayRoundingSec === 5
                  ? isZh
                    ? '5秒稳显'
                    : '5s Step'
                  : isZh
                    ? '1秒精确'
                    : '1s Exact'}{' '}
                {paceEngineExpanded ? '▾' : '▸'}
              </Text>
            </Pressable>

            {paceEngineExpanded ? (
              <View
                style={[
                  styles.inlineDrawer,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderTopColor: hairlineColor,
                  },
                ]}
              >
                <View style={{ gap: 8 }}>
                  <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                    {isZh ? '滤波响应风格（多普勒 + 2D卡尔曼 + 步频惯导）' : 'Sensor Fusion Responsiveness'}
                  </Text>
                  <View
                    style={{
                      flexDirection: 'row',
                      padding: 4,
                      gap: 4,
                      borderRadius: isZine || isChrono ? 8 : 10,
                      backgroundColor: colors.surface,
                    }}
                  >
                    {(
                      [
                        { id: 'steady' as PaceSmoothingProfile, label: isZh ? '极稳 · 巡航' : 'Steady' },
                        { id: 'balanced' as PaceSmoothingProfile, label: isZh ? '均衡 · 推荐' : 'Balanced' },
                        { id: 'responsive' as PaceSmoothingProfile, label: isZh ? '灵敏 · 间歇' : 'Fast' },
                      ] as const
                    ).map((opt) => {
                      const active = (coachingSettings.paceSmoothingProfile ?? 'balanced') === opt.id;
                      return (
                        <Pressable
                          key={opt.id}
                          onPress={() => updateCoachingSettings({ paceSmoothingProfile: opt.id })}
                          style={{
                            flex: 1,
                            height: 36,
                            borderRadius: isZine || isChrono ? 4 : 6,
                            backgroundColor: active ? colors.accent : 'transparent',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 12,
                              lineHeight: 16,
                              fontWeight: active ? '700' : '500',
                              color: active ? colors.accentText : colors.textPrimary,
                            }}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={{ gap: 8 }}>
                  <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                    {isZh ? '主屏配速稳显步进（运动手表防跳字）' : 'Hero Pace Display Rounding'}
                  </Text>
                  <View
                    style={{
                      flexDirection: 'row',
                      padding: 4,
                      gap: 4,
                      borderRadius: isZine || isChrono ? 8 : 10,
                      backgroundColor: colors.surface,
                    }}
                  >
                    {(
                      [
                        { step: 1 as const, label: isZh ? '1 秒精确' : '1s Exact' },
                        { step: 5 as const, label: isZh ? '5 秒稳显（手表同款）' : '5s Watch Mode' },
                      ] as const
                    ).map((opt) => {
                      const active = (coachingSettings.paceDisplayRoundingSec ?? 1) === opt.step;
                      return (
                        <Pressable
                          key={opt.step}
                          onPress={() => updateCoachingSettings({ paceDisplayRoundingSec: opt.step })}
                          style={{
                            flex: 1,
                            height: 36,
                            borderRadius: isZine || isChrono ? 4 : 6,
                            backgroundColor: active ? colors.accent : 'transparent',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 12,
                              lineHeight: 16,
                              fontWeight: active ? '700' : '500',
                              color: active ? colors.accentText : colors.textPrimary,
                            }}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <Text style={{ fontSize: 11, lineHeight: 16, color: colors.textMuted }}>
                    {isZh
                      ? '手机端自动融合 GNSS 硬件多普勒、2D 轨迹卡尔曼与硬件步频 IMU，自动校准个人步幅并在高架桥/隧道中平滑惯导补全。'
                      : 'Fuses GNSS hardware Doppler, 2D trajectory Kalman & phone IMU cadence with self-calibrating stride dead-reckoning through bridges and tunnels.'}
                  </Text>
                </View>
              </View>
            ) : null}

            {/* Row 6b: Voice Timbre & Live Preview Picker (Dedicated Selector) */}
            <Pressable
              onPress={() => setVoicePickerExpanded((v) => !v)}
              style={({ pressed }) => [
                styles.prefRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: hairlineColor,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '带跑播报音色' : 'Voice Coach Timbre'}
              </Text>
              <Text
                numberOfLines={1}
                style={[
                  styles.prefValue,
                  {
                    color: voicePickerExpanded ? colors.accent : colors.textSecondary,
                    maxWidth: '58%',
                  },
                ]}
              >
                {effectiveVoiceLocale === 'zh-CN' ? '中文' : 'EN'} ·{' '}
                {isZh ? activeVoicePreset.nameZh : activeVoicePreset.nameEn}
                {activeSystemVoiceObj ? ` · ${activeSystemVoiceObj.name.slice(0, 10)}` : ''}{' '}
                {voicePickerExpanded ? '▾' : '▸'}
              </Text>
            </Pressable>

            {voicePickerExpanded ? (
              <View
                style={[
                  styles.inlineDrawer,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderTopColor: hairlineColor,
                  },
                ]}
              >
                {/* Spoken language concentric 3-way segmented control (10px outer, 4px inset -> 6px inner) */}
                <View style={{ gap: 8 }}>
                  <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                    {isZh ? '播报语言（独立于界面语言）' : 'Spoken Language'}
                  </Text>
                  <View
                    style={{
                      flexDirection: 'row',
                      padding: 4,
                      gap: 4,
                      borderRadius: isZine || isChrono ? 8 : 10,
                      backgroundColor: colors.surface,
                    }}
                  >
                    {(
                      [
                        { id: 'auto' as const, label: isZh ? '跟随界面' : 'Auto' },
                        { id: 'zh-CN' as const, label: '中文' },
                        { id: 'en' as const, label: 'English' },
                      ] as const
                    ).map((opt) => {
                      const active = (coachingSettings.voiceLocale ?? 'auto') === opt.id;
                      return (
                        <Pressable
                          key={opt.id}
                          onPress={() => {
                            const nextEffLocale: Locale =
                              opt.id === 'auto' ? locale : opt.id;
                            const keepCurrentVoice =
                              coachingSettings.voiceIdentifier &&
                              inferLocaleFromVoice(
                                coachingSettings.voiceLanguage,
                                coachingSettings.voiceIdentifier,
                                nextEffLocale,
                              ) === nextEffLocale;
                            const nextVoiceId = keepCurrentVoice
                              ? coachingSettings.voiceIdentifier
                              : undefined;
                            const nextVoiceLang = keepCurrentVoice
                              ? coachingSettings.voiceLanguage
                              : undefined;
                            updateCoachingSettings({
                              voiceLocale: opt.id,
                              voiceIdentifier: nextVoiceId,
                              voiceLanguage: nextVoiceLang,
                            });
                            triggerVoicePreview(opt.label, {
                              voiceLocale: nextEffLocale,
                              voiceIdentifier: nextVoiceId,
                              voiceLanguage: nextVoiceLang,
                              rate: coachingSettings.voiceRate ?? 1.0,
                              pitch: coachingSettings.voicePitch ?? 1.0,
                            });
                          }}
                          style={{
                            flex: 1,
                            height: 36,
                            borderRadius: isZine || isChrono ? 4 : 6,
                            backgroundColor: active ? colors.accent : 'transparent',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 12,
                              lineHeight: 16,
                              fontWeight: active ? '700' : '500',
                              color: active ? colors.accentText : colors.textPrimary,
                            }}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {/* Audition action + Hairline-divided Timbre List (zero jagged 5th card, zero nested borders) */}
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                      {isZh ? '风格音色（点选试播）' : 'Coach Timbre (tap to preview)'}
                    </Text>
                    <Pressable
                      onPress={() =>
                        triggerVoicePreview(
                          isZh ? activeVoicePreset.nameZh : activeVoicePreset.nameEn,
                          {
                            voiceLocale: effectiveVoiceLocale,
                            voiceIdentifier: coachingSettings.voiceIdentifier,
                            voiceLanguage: coachingSettings.voiceLanguage,
                            rate: coachingSettings.voiceRate ?? 1.0,
                            pitch: coachingSettings.voicePitch ?? 1.0,
                          },
                        )
                      }
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        height: 36,
                        paddingHorizontal: 12,
                        borderRadius: blockRadius,
                        backgroundColor: colors.accentSoft,
                      }}
                    >
                      <Ionicons name="volume-high-outline" size={16} color={colors.accent} />
                      <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: '600', color: colors.accent }}>
                        {previewingLabel
                          ? isZh
                            ? `试播：${previewingLabel}`
                            : `Playing: ${previewingLabel}`
                          : effectiveVoiceLocale === 'zh-CN'
                            ? isZh
                              ? '试播中文'
                              : 'Test Chinese'
                            : isZh
                              ? '试播英文'
                              : 'Test English'}
                      </Text>
                    </Pressable>
                  </View>

                  <View
                    style={{
                      borderRadius: isZine || isChrono ? 6 : 12,
                      backgroundColor: colors.surface,
                      overflow: 'hidden',
                    }}
                  >
                    {VOICE_TIMBRE_PRESETS.map((preset, idx) => {
                      const active = activeVoicePreset.id === preset.id;
                      const label = isZh ? preset.nameZh : preset.nameEn;
                      return (
                        <Pressable
                          key={preset.id}
                          onPress={() => {
                            updateCoachingSettings({
                              voicePresetId: preset.id,
                              voiceRate: preset.rate,
                              voicePitch: preset.pitch,
                            });
                            triggerVoicePreview(label, {
                              voiceLocale: effectiveVoiceLocale,
                              voiceIdentifier: coachingSettings.voiceIdentifier,
                              voiceLanguage: coachingSettings.voiceLanguage,
                              rate: preset.rate,
                              pitch: preset.pitch,
                            });
                          }}
                          style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            minHeight: 48,
                            paddingHorizontal: 12,
                            paddingVertical: 8,
                            gap: 12,
                            borderTopWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                            borderTopColor: hairlineColor,
                            backgroundColor: active ? colors.accentSoft : 'transparent',
                            opacity: pressed ? 0.72 : 1,
                          })}
                        >
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text
                              style={{
                                fontSize: 13,
                                lineHeight: 18,
                                fontWeight: active ? '700' : '500',
                                color: active ? colors.accent : colors.textPrimary,
                              }}
                            >
                              {label}
                            </Text>
                            <Text
                              style={{
                                fontSize: 11,
                                lineHeight: 14,
                                fontWeight: '400',
                                color: colors.textMuted,
                              }}
                            >
                              {isZh ? preset.descZh : preset.descEn}
                            </Text>
                          </View>
                          <Ionicons
                            name={active ? 'checkmark-circle' : 'play-circle-outline'}
                            size={18}
                            color={active ? colors.accent : colors.textMuted}
                          />
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={{ gap: 8 }}>
                  <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                    {isZh
                      ? `本机系统语音引擎（${systemVoices.length} 个可用）`
                      : `Device TTS Voices (${systemVoices.length} available)`}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <Pressable
                      onPress={() => {
                        updateCoachingSettings({
                          voiceIdentifier: undefined,
                          voiceLanguage: undefined,
                        });
                        triggerVoicePreview(isZh ? '系统默认' : 'System Default', {
                          voiceLocale: effectiveVoiceLocale,
                          voiceIdentifier: undefined,
                          voiceLanguage: undefined,
                          rate: coachingSettings.voiceRate ?? 1.0,
                          pitch: coachingSettings.voicePitch ?? 1.0,
                        });
                      }}
                      style={{
                        height: 36,
                        paddingHorizontal: 12,
                        borderRadius: isZine || isChrono ? 6 : 8,
                        backgroundColor: !coachingSettings.voiceIdentifier
                          ? colors.accent
                          : colors.surface,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          lineHeight: 16,
                          fontWeight: !coachingSettings.voiceIdentifier ? '700' : '500',
                          color: !coachingSettings.voiceIdentifier
                            ? colors.accentText
                            : colors.textPrimary,
                        }}
                      >
                        {isZh ? '系统默认语音' : 'System Default'}
                      </Text>
                    </Pressable>

                    {systemVoices.map((v) => {
                      const selected = coachingSettings.voiceIdentifier === v.identifier;
                      const voiceLoc = inferLocaleFromVoice(v.language, v.identifier, effectiveVoiceLocale);
                      return (
                        <Pressable
                          key={v.identifier}
                          onPress={() => {
                            updateCoachingSettings({
                              voiceIdentifier: v.identifier,
                              voiceLanguage: v.language,
                              voiceLocale: voiceLoc,
                            });
                            triggerVoicePreview(v.name, {
                              voiceLocale: voiceLoc,
                              voiceIdentifier: v.identifier,
                              voiceLanguage: v.language,
                              rate: coachingSettings.voiceRate ?? 1.0,
                              pitch: coachingSettings.voicePitch ?? 1.0,
                            });
                          }}
                          style={{
                            height: 36,
                            paddingHorizontal: 12,
                            borderRadius: isZine || isChrono ? 6 : 8,
                            backgroundColor: selected ? colors.accent : colors.surface,
                            alignItems: 'center',
                            justifyContent: 'center',
                            maxWidth: '100%',
                          }}
                        >
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 12,
                              lineHeight: 16,
                              fontWeight: selected ? '700' : '500',
                              color: selected ? colors.accentText : colors.textPrimary,
                            }}
                          >
                            {v.name} ({v.language})
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  {voicesLoaded && systemVoices.length === 0 ? (
                    <Text style={{ fontSize: 10.5, color: colors.textMuted }}>
                      {isZh
                        ? '当前系统仅暴露默认语音；上面的 5 档风格音色依然生效，也可在手机「系统设置 -> 文字转语音」安装更多中文发音人。'
                        : 'Only default device voice detected; all 5 coach timbre presets above still apply.'}
                    </Text>
                  ) : null}
                </View>
              </View>
            ) : null}

            {/* Row 6c: Keep Screen On during runs */}
            <Pressable
              onPress={() =>
                updateCoachingSettings({ keepScreenOn: !coachingSettings.keepScreenOn })
              }
              style={({ pressed }) => [
                styles.prefRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: hairlineColor,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '跑步中屏幕常亮' : 'Keep Screen On'}
              </Text>
              <Text
                style={[
                  styles.prefValue,
                  {
                    color: coachingSettings.keepScreenOn
                      ? colors.accent
                      : colors.textMuted,
                  },
                ]}
              >
                {coachingSettings.keepScreenOn
                  ? isZh
                    ? '开启'
                    : 'ON'
                  : isZh
                    ? '关闭 · 锁屏省电'
                    : 'OFF · Save Battery'}
              </Text>
            </Pressable>

            {/* Row 6d: Android Background GPS & Battery Whitelist */}
            {Platform.OS === 'android' ? (
              <Pressable
                onPress={() => {
                  void (async () => {
                    await requestNotificationPermission();
                    await requestGpsPermissions(true);
                    await openBatteryOptimizationSettings();
                    const state = await getBackgroundRunReadiness();
                    setBgReadiness(state);
                  })();
                }}
                style={({ pressed }) => [
                  styles.prefRow,
                  {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: hairlineColor,
                    opacity: pressed ? 0.65 : 1,
                  },
                ]}
              >
                <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                  {isZh ? '锁屏后台保活 (GPS/语音)' : 'Locked-Screen Background GPS'}
                </Text>
                <Text
                  style={[
                    styles.prefValue,
                    {
                      color: bgReadiness?.batteryOptimizationIgnored
                        ? colors.success
                        : colors.warning,
                    },
                  ]}
                >
                  {bgReadiness?.batteryOptimizationIgnored
                    ? isZh
                      ? '无限制 · 已就绪'
                      : 'Unrestricted'
                    : isZh
                      ? '去设为无限制 ›'
                      : 'Configure ›'}
                </Text>
              </Pressable>
            ) : null}

            {/* Row 7: Athlete Profile (tap expands inline compact editor) */}
            <Pressable
              onPress={() => setProfileExpanded((v) => !v)}
              style={({ pressed }) => [
                styles.prefRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: hairlineColor,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '跑者跑力档案' : 'Athlete Profile'}
              </Text>
              <Text
                style={[
                  styles.prefValue,
                  {
                    color: profileExpanded ? colors.accent : colors.textSecondary,
                    fontFamily: surface.numericFontFamily,
                  },
                ]}
              >
                {profile.displayName} · VDOT {profile.fitnessVdot.toFixed(1)}{' '}
                {profileExpanded ? '▾' : '▸'}
              </Text>
            </Pressable>

            {profileExpanded ? (
              <View
                style={[
                  styles.inlineDrawer,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderTopColor: hairlineColor,
                  },
                ]}
              >
                <View style={styles.inputRow}>
                  <View style={{ flex: 2 }}>
                    <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                      {t('settings.displayName')}
                    </Text>
                    <TextInput
                      value={displayName}
                      onChangeText={setDisplayName}
                      style={[
                        styles.compactInput,
                        {
                          backgroundColor: colors.surface,
                          color: colors.textPrimary,
                          borderRadius: blockRadius,
                        },
                      ]}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                      VDOT
                    </Text>
                    <TextInput
                      value={vdotText}
                      onChangeText={setVdotText}
                      keyboardType="decimal-pad"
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
                </View>

                <View style={styles.inputRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                      {t('settings.maxHr')}
                    </Text>
                    <TextInput
                      value={maxHrText}
                      onChangeText={setMaxHrText}
                      keyboardType="number-pad"
                      placeholder="190"
                      placeholderTextColor={colors.textMuted}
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
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                      {t('settings.restingHr')}
                    </Text>
                    <TextInput
                      value={restingHrText}
                      onChangeText={setRestingHrText}
                      keyboardType="number-pad"
                      placeholder="50"
                      placeholderTextColor={colors.textMuted}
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
                </View>

                <Pressable
                  onPress={() => {
                    void handleSaveProfile();
                  }}
                  style={({ pressed }) => [
                    styles.saveProfileBtn,
                    {
                      backgroundColor: profileSavedFlash
                        ? colors.success
                        : pressed
                          ? colors.accentPressed
                          : colors.accent,
                      borderRadius: blockRadius,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.saveProfileText,
                      {
                        color: profileSavedFlash
                          ? colors.textInverse
                          : colors.accentText,
                      },
                    ]}
                  >
                    {profileSavedFlash ? t('common.done') : t('common.save')}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {/* Row 8: Android Gemini AppFunctions (embedded hairline row + clean expandable drawer) */}
            <AndroidGeminiSection embedded hairlineColor={hairlineColor} />

            {/* Row 9: Self-Hosted Sync Hub (embedded hairline row + clean expandable drawer) */}
            <SelfHostedSyncSection embedded hairlineColor={hairlineColor} />
          </View>
        </View>

        {/* 3. EXACT PREVIEW-MATCHED IMPORT / EXPORT CARD + RESET DEMO DATA */}
        <DataMigrationSection />

        {/* Quiet Local-First Footer */}
        <Text style={[styles.footerNote, { color: colors.textMuted }]}>
          {t('settings.localFirstNote')}
        </Text>
      </ScrollView>

      {/* Full BYO AI Provider Manager Modal */}
      <ProviderManagerModal
        visible={providerModalVisible}
        editingProvider={activeAiProvider}
        onClose={() => setProviderModalVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 36,
    gap: 14,
  },
  headerBlock: {
    gap: 1,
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
  },
  skinCard: {
    padding: 12,
    gap: 8,
  },
  skinHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  skinEyebrow: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  skinToggleText: {
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: '700',
  },
  skinStrip: {
    gap: 6,
  },
  skinGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  skinStripPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 9,
    paddingVertical: 5,
    gap: 5,
  },
  skinGridPill: {
    width: '48%',
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 5,
  },
  swatchDots: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  swatchDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  swatchDotOverlap: {
    marginLeft: -3,
  },
  skinCode: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
  },
  skinName: {
    fontSize: 11,
    lineHeight: 14,
    flexShrink: 1,
  },
  prefRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10,
  },
  prefLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  prefValue: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  rightCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  microAction: {
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 2,
  },
  inlineDrawer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 10,
  },
  subInlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  subLabel: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: '500',
  },
  subVal: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  tuningBlock: {
    gap: 5,
  },
  subMetaLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
    marginBottom: 3,
  },
  optionRow: {
    flexDirection: 'row',
    gap: 6,
  },
  optionChip: {
    flex: 1,
    paddingVertical: 6,
    alignItems: 'center',
  },
  optionChipText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
  },
  compactInput: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    fontSize: 12,
    lineHeight: 16,
  },
  saveProfileBtn: {
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveProfileText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  footerNote: {
    fontSize: 10,
    lineHeight: 14,
    textAlign: 'center',
    paddingVertical: 4,
  },
});
