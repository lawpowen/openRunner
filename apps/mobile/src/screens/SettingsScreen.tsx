import React, { useEffect, useState } from 'react';
import {
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useCoreApp } from '../store/AppContext';
import { THEME_SKINS } from '../theme/tokens';
import { ToggleSwitch } from '../components/common/ToggleSwitch';
import { AthleteProfileCard } from '../components/settings/AthleteProfileCard';
import { ProviderManagerModal } from '../components/settings/ProviderManagerModal';
import { AndroidGeminiSection } from '../components/settings/AndroidGeminiSection';
import { BleSensorsSection } from '../components/settings/BleSensorsSection';
import { HealthConnectSection } from '../components/settings/HealthConnectSection';
import { SelfHostedSyncSection } from '../components/settings/SelfHostedSyncSection';
import { StravaAutoPullSection } from '../components/settings/StravaAutoPullSection';
import { DataMigrationSection } from '../components/settings/DataMigrationSection';
import { AppIconPickerCard } from '../components/settings/AppIconPickerCard';
import { VoiceSettingsModal } from '../components/settings/VoiceSettingsModal';
import {
  inferLocaleFromVoice,
} from '../services/audioCoach';
import {
  getBackgroundRunReadiness,
  openBatteryOptimizationSettings,
  requestNotificationPermission,
  type BackgroundRunReadiness,
} from '../services/runKeepAlive';
import { requestGpsPermissions } from '../services/gpsTracker';
import type { CarryModePreference, Locale, PaceSmoothingProfile } from '@openrunner/core';
import appConfig from '../../app.json';

const APP_VERSION = appConfig.expo.version;
const APP_BUILD_CODE = appConfig.expo.android?.versionCode;
const VERSION_BADGE =
  Platform.OS === 'web'
    ? `v${APP_VERSION} · Web`
    : `v${APP_VERSION} (${APP_BUILD_CODE ?? ''})`;

const HYSTERESIS_OPTIONS = [8, 12, 15, 20] as const;
const COOLDOWN_OPTIONS = [30, 45, 60, 90] as const;
const CADENCE_TARGET_OPTIONS = [165, 170, 175, 180] as const;

export function SettingsScreen(): React.ReactElement {
  const {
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
    updateCoachingSettings,
    pullStravaNow,
  } = useCoreApp();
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
  const [voiceModalVisible, setVoiceModalVisible] = useState(false);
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

  const voiceRateLabel = (() => {
    const r = coachingSettings.voiceRate ?? 1.0;
    return `${r.toFixed(2).replace(/\.?0+$/, '')}×`;
  })();
  const voiceRowSummary = `${effectiveVoiceLocale === 'zh-CN' ? '中文' : 'EN'} · ${
    coachingSettings.voiceName || (isZh ? '系统默认' : 'Default')
  } · ${voiceRateLabel}`;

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
          <View style={styles.headerTitleRow}>
            <View style={{ flex: 1, gap: 1 }}>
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
            <Text style={[styles.versionBadge, { color: colors.textMuted }]}>
              {VERSION_BADGE}
            </Text>
          </View>
        </View>

        {/* 0. Strava-Style Athlete Profile Card */}
        <AthleteProfileCard />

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
              accessibilityRole="switch"
              accessibilityState={{ checked: coachingSettings.autoPause }}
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
              <ToggleSwitch interactive={false} value={coachingSettings.autoPause} />
            </Pressable>

            {/* Row 5: GAP-Aware Alerts (tap toggles immediately) */}
            <Pressable
              onPress={() =>
                updateCoachingSettings({ useGapAlerts: !coachingSettings.useGapAlerts })
              }
              accessibilityRole="switch"
              accessibilityState={{ checked: coachingSettings.useGapAlerts }}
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
              <ToggleSwitch interactive={false} value={coachingSettings.useGapAlerts} />
            </Pressable>

            {/* Row 6: Voice Coaching (tap toggles; subtle Tuning link to the left keeps all switches right-aligned) */}
            <Pressable
              onPress={() =>
                updateCoachingSettings({ voiceEnabled: !coachingSettings.voiceEnabled })
              }
              accessibilityRole="switch"
              accessibilityState={{ checked: coachingSettings.voiceEnabled }}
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
                <ToggleSwitch interactive={false} value={coachingSettings.voiceEnabled} />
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
                  accessibilityRole="switch"
                  accessibilityState={{ checked: coachingSettings.hapticsEnabled }}
                  style={styles.subInlineRow}
                >
                  <Text style={[styles.subLabel, { color: colors.textPrimary }]}>
                    {t('settings.hapticCues')}
                  </Text>
                  <ToggleSwitch interactive={false} value={coachingSettings.hapticsEnabled} />
                </Pressable>

                <Pressable
                  onPress={() =>
                    updateCoachingSettings({
                      announceKmSplits: coachingSettings.announceKmSplits === false,
                    })
                  }
                  accessibilityRole="switch"
                  accessibilityState={{ checked: coachingSettings.announceKmSplits !== false }}
                  style={styles.subInlineRow}
                >
                  <View style={{ flex: 1, paddingRight: 10 }}>
                    <Text style={[styles.subLabel, { color: colors.textPrimary }]}>
                      {isZh ? '每公里配速播报' : 'Per-km Split Pace Voice'}
                    </Text>
                    <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                      {isZh
                        ? '每完成 1 公里自动语音播报上一公里配速'
                        : 'Announce completed km split pace aloud'}
                    </Text>
                  </View>
                  <ToggleSwitch
                    interactive={false}
                    value={coachingSettings.announceKmSplits !== false}
                  />
                </Pressable>

                <Pressable
                  onPress={() =>
                    updateCoachingSettings({
                      announceHrInSplits: !coachingSettings.announceHrInSplits,
                    })
                  }
                  accessibilityRole="switch"
                  accessibilityState={{ checked: coachingSettings.announceHrInSplits }}
                  style={styles.subInlineRow}
                >
                  <Text style={[styles.subLabel, { color: colors.textPrimary }]}>
                    {isZh ? '整公里播报心率' : 'Announce HR in Splits'}
                  </Text>
                  <ToggleSwitch interactive={false} value={coachingSettings.announceHrInSplits} />
                </Pressable>

                <Pressable
                  onPress={() =>
                    updateCoachingSettings({
                      announceCadenceInSplits: !coachingSettings.announceCadenceInSplits,
                    })
                  }
                  accessibilityRole="switch"
                  accessibilityState={{ checked: coachingSettings.announceCadenceInSplits }}
                  style={styles.subInlineRow}
                >
                  <Text style={[styles.subLabel, { color: colors.textPrimary }]}>
                    {isZh ? '整公里播报步频' : 'Announce Cadence in Splits'}
                  </Text>
                  <ToggleSwitch interactive={false} value={coachingSettings.announceCadenceInSplits} />
                </Pressable>

                <Pressable
                  onPress={() =>
                    updateCoachingSettings({
                      hrZoneAlertEnabled: !coachingSettings.hrZoneAlertEnabled,
                    })
                  }
                  accessibilityRole="switch"
                  accessibilityState={{ checked: coachingSettings.hrZoneAlertEnabled }}
                  style={styles.subInlineRow}
                >
                  <Text style={[styles.subLabel, { color: colors.textPrimary }]}>
                    {isZh ? '心率区间超限提醒' : 'HR Zone Alerts'}
                  </Text>
                  <ToggleSwitch interactive={false} value={coachingSettings.hrZoneAlertEnabled} />
                </Pressable>

                <Pressable
                  onPress={() =>
                    updateCoachingSettings({
                      cadenceAlertEnabled: !coachingSettings.cadenceAlertEnabled,
                    })
                  }
                  accessibilityRole="switch"
                  accessibilityState={{ checked: coachingSettings.cadenceAlertEnabled }}
                  style={styles.subInlineRow}
                >
                  <Text style={[styles.subLabel, { color: colors.textPrimary }]}>
                    {isZh ? '低步频提醒' : 'Low Cadence Alert'}
                  </Text>
                  <ToggleSwitch interactive={false} value={coachingSettings.cadenceAlertEnabled} />
                </Pressable>

                {coachingSettings.cadenceAlertEnabled ? (
                  <View style={styles.tuningBlock}>
                    <Text style={[styles.subMetaLabel, { color: colors.textSecondary }]}>
                      {isZh
                        ? `最低目标步频：${coachingSettings.targetMinCadenceSpm} spm`
                        : `Min Target Cadence: ${coachingSettings.targetMinCadenceSpm} spm`}
                    </Text>
                    <View style={styles.optionRow}>
                      {CADENCE_TARGET_OPTIONS.map((spm) => {
                        const active = coachingSettings.targetMinCadenceSpm === spm;
                        return (
                          <Pressable
                            key={spm}
                            onPress={() =>
                              updateCoachingSettings({ targetMinCadenceSpm: spm })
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
                              {spm}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ) : null}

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
                {isZh ? '实时配速平滑' : 'Live Pace Smoothing'}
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
                    {isZh ? '响应速度' : 'Responsiveness'}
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
                    {isZh ? '显示步进' : 'Display Step'}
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
                        { step: 5 as const, label: isZh ? '5 秒步进' : '5s Step' },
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
                </View>
              </View>
            ) : null}

            {/* Row 6b: Coaching Voice Modal Trigger */}
            <Pressable
              onPress={() => setVoiceModalVisible(true)}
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
                {isZh ? '带跑声音' : 'Coaching Voice'}
              </Text>
              <Text
                numberOfLines={1}
                style={[
                  styles.prefValue,
                  {
                    color: colors.textSecondary,
                    maxWidth: '58%',
                  },
                ]}
              >
                {voiceRowSummary} ›
              </Text>
            </Pressable>

            {/* Row 6c: Carry Mode (4-option segmented selector) */}
            <View
              style={{
                paddingVertical: 12,
                paddingHorizontal: 16,
                gap: 8,
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: hairlineColor,
              }}
            >
              <Text style={[styles.prefLabel, { color: colors.textPrimary }]}>
                {isZh ? '手机携带位置' : 'Phone Carry Mode'}
              </Text>
              <View
                style={{
                  flexDirection: 'row',
                  padding: 4,
                  gap: 4,
                  borderRadius: isZine || isChrono ? 8 : 10,
                  backgroundColor: colors.surfaceMuted,
                }}
              >
                {(
                  [
                    { id: 'auto' as CarryModePreference, label: isZh ? '自动' : 'Auto' },
                    { id: 'rear_pocket' as CarryModePreference, label: isZh ? '后腰袋' : 'Waist' },
                    { id: 'armband' as CarryModePreference, label: isZh ? '臂包' : 'Arm' },
                    { id: 'handheld' as CarryModePreference, label: isZh ? '手持' : 'Hand' },
                  ] as const
                ).map((opt) => {
                  const active = (coachingSettings.carryMode ?? 'auto') === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => updateCoachingSettings({ carryMode: opt.id })}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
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
                        numberOfLines={1}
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

            {/* Row 6d: Keep Screen On during runs */}
            <Pressable
              onPress={() =>
                updateCoachingSettings({ keepScreenOn: !coachingSettings.keepScreenOn })
              }
              accessibilityRole="switch"
              accessibilityState={{ checked: Boolean(coachingSettings.keepScreenOn) }}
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
              <ToggleSwitch interactive={false} value={Boolean(coachingSettings.keepScreenOn)} />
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

            {/* Row 7a: Bluetooth LE HR & Cadence Sensors */}
            <BleSensorsSection embedded hairlineColor={hairlineColor} />

            {/* Row 7b: Android Health Connect Watch HR & Run Sync */}
            <HealthConnectSection embedded hairlineColor={hairlineColor} />

            {/* Row 7c: BYO Strava Read-Only Auto-Pull */}
            <StravaAutoPullSection
              embedded
              hairlineColor={hairlineColor}
              onPullNow={() => pullStravaNow({ daysBack: 14, silent: false })}
            />

            {/* Row 8: Android Gemini AppFunctions (embedded hairline row + clean expandable drawer) */}
            <AndroidGeminiSection embedded hairlineColor={hairlineColor} />

            {/* Row 9: Self-Hosted Sync Hub (embedded hairline row + clean expandable drawer) */}
            <SelfHostedSyncSection embedded hairlineColor={hairlineColor} />
          </View>
        </View>

        {/* 3. EXACT PREVIEW-MATCHED IMPORT / EXPORT CARD + RESET DEMO DATA */}
        <DataMigrationSection />

        {/* Bundled App Version Footer */}
        <Text style={[styles.versionFooter, { color: colors.textMuted }]}>
          {`openRunner v${APP_VERSION}${APP_BUILD_CODE ? ` · Build ${APP_BUILD_CODE}` : ''} · ${
            Platform.OS === 'web' ? 'Web' : 'Android'
          }`}
        </Text>
      </ScrollView>

      {/* Coaching Voice Picker Modal */}
      <VoiceSettingsModal
        visible={voiceModalVisible}
        onClose={() => setVoiceModalVisible(false)}
      />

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
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 8,
  },
  versionBadge: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    paddingBottom: 2,
  },
  versionFooter: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
    paddingTop: 2,
    paddingBottom: 8,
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
