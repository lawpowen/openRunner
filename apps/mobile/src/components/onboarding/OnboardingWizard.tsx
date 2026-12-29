import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { KeyboardSafeView } from '../common/KeyboardSafeView';
import {
  STANDARD_DISTANCES,
  calculatePaceZonesFromVdot,
  calculateVdotFromRace,
  formatPaceRange,
  kmToMeters,
  milesToMeters,
  type AiProviderConfig,
  type DistanceCategory,
  type Locale,
  type PersonalRecord,
  type ShoeRecord,
  type UnitSystem,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { THEME_SKINS } from '../../theme/tokens';
import {
  isLocalNetworkUrl,
  saveProviderApiKey,
  testProviderConnection,
  type ProviderTestResult,
} from '../../services/aiClient';
import {
  checkSyncServerHealth,
  pullSyncSnapshot,
  saveSyncConfig,
} from '../../services/syncClient';
import { formatIsoDateLocal, parseRaceTimeString } from '../stats/statsHelpers';
import { formatDigitsAsDuration } from '../../utils/digitTimeInput';
import { AppIconArtwork } from '../settings/AppIconPickerCard';

export interface OnboardingWizardProps {
  onFinished: (targetTab: 'plan' | 'ai' | 'settings') => void;
}

type StepIndex = 0 | 1 | 2 | 3;
type AnchorMode = 'race' | 'vdot';

const RACE_OPTIONS: Array<{ key: DistanceCategory; labelZh: string; labelEn: string; placeholder: string }> = [
  { key: '5K', labelZh: '5 公里', labelEn: '5K', placeholder: '22:30' },
  { key: '10K', labelZh: '10 公里', labelEn: '10K', placeholder: '46:30' },
  { key: 'HM', labelZh: '半马', labelEn: 'Half', placeholder: '1:42:00' },
  { key: 'FM', labelZh: '全马', labelEn: 'Marathon', placeholder: '3:35:00' },
];

const QUICK_AI_TEMPLATES: Array<{
  id: string;
  labelZh: string;
  labelEn: string;
  providerType: AiProviderConfig['providerType'];
  nameZh: string;
  nameEn: string;
  baseUrl: string;
  modelId: string;
}> = [
  {
    id: 'local',
    labelZh: '私网 / 本地模型',
    labelEn: 'Local / Tailscale',
    providerType: 'openai_compat',
    nameZh: '本地 / 私网大模型',
    nameEn: 'Local / Private LLM',
    baseUrl: 'https://your-host.ts.net/v1',
    modelId: 'local-model',
  },
  {
    id: 'gemini',
    labelZh: 'Gemini',
    labelEn: 'Gemini',
    providerType: 'gemini',
    nameZh: 'Google Gemini',
    nameEn: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    modelId: 'gemini-2.5-flash',
  },
  {
    id: 'openai',
    labelZh: 'OpenAI',
    labelEn: 'OpenAI',
    providerType: 'openai_compat',
    nameZh: 'OpenAI',
    nameEn: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    modelId: 'gpt-4o-mini',
  },
  {
    id: 'claude',
    labelZh: 'Claude',
    labelEn: 'Claude',
    providerType: 'anthropic',
    nameZh: 'Anthropic Claude',
    nameEn: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com/v1',
    modelId: 'claude-3-5-sonnet-latest',
  },
];

export function OnboardingWizard({ onFinished }: OnboardingWizardProps): React.ReactElement {
  const {
    profile,
    isUntouchedDemo,
    locale,
    unitSystem,
    skinId,
    theme,
    setLocale,
    setUnitSystem,
    setSkinId,
    resetToCleanState,
    resetToSeedData,
    saveProfile,
    upsertPr,
    saveShoe,
    saveAiProvider,
    importFullJsonBackup,
    completeOnboarding,
  } = useApp();

  const { colors, surface, typography } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const radius = isZine || isChrono ? 8 : 14;
  const pillRadius = isZine || isChrono ? 6 : 999;
  const hairline = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  const [step, setStep] = useState<StepIndex>(0);

  // Step 2: Runner profile & optional shoe
  const [displayName, setDisplayName] = useState(() =>
    isUntouchedDemo || profile.displayName === 'Alex Chen' ? '' : profile.displayName,
  );
  const [anchorMode, setAnchorMode] = useState<AnchorMode>('race');
  const [raceCategory, setRaceCategory] = useState<DistanceCategory>('10K');
  const [raceTimeText, setRaceTimeText] = useState('');
  const [saveRaceToPrWall, setSaveRaceToPrWall] = useState(true);
  const [vdotInput, setVdotInput] = useState(
    isUntouchedDemo ? '45.0' : profile.fitnessVdot.toFixed(1),
  );
  const [maxHrText, setMaxHrText] = useState('');
  const [restingHrText, setRestingHrText] = useState('');
  const [shoeName, setShoeName] = useState('');
  const [shoeBrand, setShoeBrand] = useState('');
  const [shoeInitKm, setShoeInitKm] = useState('0');
  const [shoeMaxKm, setShoeMaxKm] = useState(unitSystem === 'imperial' ? '375' : '600');

  // Step 3: Optional AI Gateway & Self-Hosted Sync
  const [aiName, setAiName] = useState('');
  const [aiProtocol, setAiProtocol] = useState<AiProviderConfig['providerType']>('openai_compat');
  const [aiBaseUrl, setAiBaseUrl] = useState('');
  const [aiModelId, setAiModelId] = useState('');
  const [aiApiKey, setAiApiKey] = useState('');
  const [aiTesting, setAiTesting] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<ProviderTestResult | null>(null);

  const [syncExpanded, setSyncExpanded] = useState(false);
  const [syncUrl, setSyncUrl] = useState('');
  const [syncToken, setSyncToken] = useState('');
  const [syncBusy, setSyncBusy] = useState<'test' | 'pull' | null>(null);
  const [syncFeedback, setSyncFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );

  // Step 4: Finishing state
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Derived VDOT + live 5-zone preview
  const parsedRaceSec = useMemo(() => {
    if (!raceTimeText.trim()) return null;
    const sec = parseRaceTimeString(raceTimeText);
    return sec && sec >= 600 && sec <= 36000 ? sec : null;
  }, [raceTimeText]);

  const computedVdot = useMemo(() => {
    if (anchorMode === 'race' && parsedRaceSec) {
      const dist = STANDARD_DISTANCES[raceCategory];
      const est = calculateVdotFromRace(dist, parsedRaceSec);
      if (Number.isFinite(est) && est >= 20 && est <= 85) {
        return Math.round(est * 10) / 10;
      }
    }
    const manual = Number(vdotInput);
    if (Number.isFinite(manual) && manual >= 20 && manual <= 85) {
      return Math.round(manual * 10) / 10;
    }
    return 45.0;
  }, [anchorMode, parsedRaceSec, raceCategory, vdotInput]);

  const previewZones = useMemo(() => calculatePaceZonesFromVdot(computedVdot), [computedVdot]);

  const hasValidAiConfig = useMemo(() => {
    return /^https?:\/\//i.test(aiBaseUrl.trim()) && aiModelId.trim().length > 0;
  }, [aiBaseUrl, aiModelId]);

  const isLocalAi = aiProtocol === 'openai_compat' && isLocalNetworkUrl(aiBaseUrl.trim());

  const handleApplyAiTemplate = (tpl: (typeof QUICK_AI_TEMPLATES)[number]) => {
    setAiProtocol(tpl.providerType);
    setAiName(isZh ? tpl.nameZh : tpl.nameEn);
    setAiBaseUrl(tpl.baseUrl);
    setAiModelId(tpl.modelId);
    setAiTestResult(null);
  };

  const handleTestAi = async () => {
    if (!hasValidAiConfig) {
      setAiTestResult({
        ok: false,
        latencyMs: 0,
        message: isZh
          ? '请先填写合法的 Base URL（以 http:// 或 https:// 开头）与 Model ID。'
          : 'Enter a valid http(s):// Base URL and Model ID first.',
      });
      return;
    }
    setAiTesting(true);
    setAiTestResult(null);
    try {
      const draft: AiProviderConfig = {
        id: 'onboarding-test',
        name: aiName.trim() || (isZh ? '自定义 AI 模型' : 'Custom AI'),
        providerType: aiProtocol,
        baseUrl: aiBaseUrl.trim(),
        modelId: aiModelId.trim(),
        apiKey: aiApiKey.trim() || undefined,
        isDefault: true,
      };
      const result = await testProviderConnection(draft, locale);
      setAiTestResult(result);
    } finally {
      setAiTesting(false);
    }
  };

  const handleTestSync = async () => {
    if (!syncUrl.trim()) {
      setSyncFeedback({
        kind: 'error',
        text: isZh ? '请先输入同步服务器地址。' : 'Enter a Sync Server URL first.',
      });
      return;
    }
    setSyncBusy('test');
    setSyncFeedback(null);
    try {
      const saved = await saveSyncConfig({ serverUrl: syncUrl, token: syncToken });
      const res = await checkSyncServerHealth(saved, locale);
      setSyncFeedback({
        kind: res.ok ? 'success' : 'error',
        text: res.message,
      });
    } catch (err) {
      setSyncFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncBusy(null);
    }
  };

  const handlePullFromSync = async () => {
    if (!syncUrl.trim()) {
      setSyncFeedback({
        kind: 'error',
        text: isZh ? '请先输入同步服务器地址。' : 'Enter a Sync Server URL first.',
      });
      return;
    }
    setSyncBusy('pull');
    setSyncFeedback(null);
    try {
      const saved = await saveSyncConfig({ serverUrl: syncUrl, token: syncToken });
      const pulled = await pullSyncSnapshot(saved, locale);
      await importFullJsonBackup(pulled.snapshotJson);
      await completeOnboarding();
      onFinished('plan');
    } catch (err) {
      setSyncFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncBusy(null);
    }
  };

  const handleCompleteCleanSetup = async (targetTab: 'plan' | 'ai' | 'settings') => {
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const cleanName = displayName.trim() || (isZh ? '跑者' : 'Runner');
      const parsedMaxHr = Number(maxHrText);
      const parsedRestHr = Number(restingHrText);
      const validMaxHr =
        Number.isFinite(parsedMaxHr) && parsedMaxHr >= 120 && parsedMaxHr <= 230
          ? Math.round(parsedMaxHr)
          : undefined;
      const validRestHr =
        Number.isFinite(parsedRestHr) && parsedRestHr >= 30 && parsedRestHr <= 110
          ? Math.round(parsedRestHr)
          : undefined;

      // Always start from a clean slate if coming from untouched legacy demo data or fresh DB
      if (isUntouchedDemo) {
        await resetToCleanState({
          displayName: cleanName,
          locale,
          unitSystem,
          fitnessVdot: computedVdot,
          maxHr: validMaxHr,
          restingHr: validRestHr,
        });
      } else {
        await saveProfile({
          ...profile,
          id: profile.id === 'athlete-01' ? 'athlete-primary' : profile.id,
          displayName: cleanName,
          locale,
          unitSystem,
          fitnessVdot: computedVdot,
          maxHr: validMaxHr,
          restingHr: validRestHr,
          updatedAt: new Date().toISOString(),
        });
      }

      // Optional: Save initial PR from Step 2 race time
      if (anchorMode === 'race' && parsedRaceSec && saveRaceToPrWall) {
        const dist = STANDARD_DISTANCES[raceCategory];
        const avgPace = Math.round(parsedRaceSec / (dist / 1000));
        const pr: PersonalRecord = {
          id: `pr-init-${raceCategory.toLowerCase()}-${Date.now()}`,
          distanceCategory: raceCategory,
          distanceMeters: dist,
          durationSec: parsedRaceSec,
          avgPaceSecPerKm: avgPace,
          estimatedVdot: computedVdot,
          achievedAt: `${formatIsoDateLocal(new Date())}T08:00:00.000Z`,
          source: 'manual_race',
          raceName: isZh ? '初始录入最佳成绩' : 'Initial Baseline PR',
          isAllTimeBest: true,
        };
        await upsertPr(pr);
      }

      // Optional: Create first running shoe
      if (shoeName.trim()) {
        const initVal = Math.max(0, Number(shoeInitKm) || 0);
        const maxVal = Math.max(100, Number(shoeMaxKm) || (unitSystem === 'imperial' ? 375 : 600));
        const toMeters = (val: number) =>
          Math.round(unitSystem === 'imperial' ? milesToMeters(val) : kmToMeters(val));
        const shoe: ShoeRecord = {
          id: `shoe-init-${Date.now()}`,
          name: shoeName.trim(),
          brand: shoeBrand.trim() || undefined,
          initialDistanceMeters: toMeters(initVal),
          loggedDistanceMeters: 0,
          maxDistanceMeters: toMeters(maxVal),
          defaultForTypes: ['easy', 'long', 'tempo', 'interval'],
          isRetired: false,
          createdAt: new Date().toISOString(),
        };
        await saveShoe(shoe);
      }

      // Optional: Save configured AI provider
      if (hasValidAiConfig) {
        const providerId = `provider-init-${Date.now()}`;
        if (aiApiKey.trim()) {
          await saveProviderApiKey(providerId, aiApiKey.trim());
        }
        await saveAiProvider({
          id: providerId,
          name: aiName.trim() || aiModelId.trim(),
          providerType: aiProtocol,
          baseUrl: aiBaseUrl.trim(),
          modelId: aiModelId.trim(),
          isDefault: true,
        });
      }

      // Optional: Save Self-Hosted Sync settings
      if (syncUrl.trim()) {
        await saveSyncConfig({ serverUrl: syncUrl, token: syncToken });
      }

      await completeOnboarding();
      onFinished(targetTab);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLoadDemoExplicit = async () => {
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const currentLocale: Locale = locale;
      const currentUnit: UnitSystem = unitSystem;
      await resetToSeedData();
      await setLocale(currentLocale);
      await setUnitSystem(currentUnit);
      await completeOnboarding();
      onFinished('plan');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const stepLabels = isZh
    ? ['偏好与外观', '跑者档案', 'AI 与同步', '开始使用']
    : ['Style', 'Profile', 'AI & Sync', 'Ready'];

  const activeSkinMeta = THEME_SKINS.find((s) => s.id === skinId) ?? THEME_SKINS[9]!;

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
        style={[
          styles.container,
          { backgroundColor: colors.bg, borderColor: colors.border },
          Platform.OS === 'web' ? styles.webShell : null,
        ]}
      >
        <KeyboardSafeView style={styles.container}>
          {/* Top Progress Header */}
        <View style={[styles.topHeader, { borderBottomColor: hairline }]}>
          <View style={styles.brandRow}>
            <View style={[styles.brandBadge, { borderColor: hairline, borderWidth: StyleSheet.hairlineWidth }]}>
              <AppIconArtwork iconId="r6" size={32} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.brandTitle, { color: colors.textPrimary, fontFamily: surface.displayFontFamily }]}>
                openRunner
              </Text>
              <Text style={[styles.brandSub, { color: colors.textSecondary }]}>
                {isZh ? '初始配置引导 · 100% 本地优先' : 'Initial Setup · 100% Local-First'}
              </Text>
            </View>
            <Text style={[styles.stepCounter, { color: colors.accent, fontFamily: typography.mono.fontFamily }]}>
              {step + 1} / 4
            </Text>
          </View>

          <View style={styles.progressTrack}>
            {stepLabels.map((label, idx) => {
              const active = idx === step;
              const done = idx < step;
              return (
                <Pressable
                  key={label}
                  onPress={() => setStep(idx as StepIndex)}
                  style={styles.progressCol}
                >
                  <View
                    style={[
                      styles.progressBar,
                      {
                        backgroundColor: active || done ? colors.accent : colors.surfaceMuted,
                        opacity: done ? 0.6 : 1,
                      },
                    ]}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.progressLabel,
                      {
                        color: active ? colors.textPrimary : colors.textMuted,
                        fontWeight: active ? '700' : '500',
                      },
                    ]}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Scrollable Step Body */}
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* STEP 1: Language, Units, 10 Visual Skins */}
          {step === 0 && (
            <View style={styles.stepStack}>
              <Text style={[styles.stepTitle, { color: colors.textPrimary, fontFamily: surface.displayFontFamily }]}>
                {isZh ? '选择语言、单位与视觉风格' : 'Language, Units & Visual Style'}
              </Text>
              <Text style={[styles.stepDesc, { color: colors.textSecondary }]}>
                {isZh
                  ? '所有数据仅存于你的手机本地，无账号强制登录。先定好最顺手的界面风格吧。'
                  : 'All data stays local on your device with zero account lock-in. Pick your preferred setup.'}
              </Text>

              {/* Language */}
              <View style={[surface.cardStyle, styles.card]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '界面语言' : 'LANGUAGE'}
                </Text>
                <View style={styles.twoColRow}>
                  {(
                    [
                      { key: 'zh-CN', label: '简体中文' },
                      { key: 'en', label: 'English' },
                    ] as const
                  ).map((opt) => {
                    const selected = locale === opt.key;
                    return (
                      <Pressable
                        key={opt.key}
                        onPress={() => void setLocale(opt.key)}
                        style={[
                          styles.choiceBtn,
                          {
                            backgroundColor: selected ? colors.accent : colors.surfaceMuted,
                            borderRadius: radius,
                            borderWidth: isZine ? 1.5 : 0,
                            borderColor: '#0D0D0D',
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.choiceText,
                            { color: selected ? colors.accentText : colors.textPrimary },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
                  {isZh ? '距离与配速单位' : 'UNITS'}
                </Text>
                <View style={styles.twoColRow}>
                  {(
                    [
                      { key: 'metric', label: isZh ? '公制 (公里 / 分每公里)' : 'Metric (km, min/km)' },
                      { key: 'imperial', label: isZh ? '英制 (英里 / 分每英里)' : 'Imperial (mi, min/mi)' },
                    ] as const
                  ).map((opt) => {
                    const selected = unitSystem === opt.key;
                    return (
                      <Pressable
                        key={opt.key}
                        onPress={() => {
                          void setUnitSystem(opt.key);
                          setShoeMaxKm(opt.key === 'imperial' ? '375' : '600');
                        }}
                        style={[
                          styles.choiceBtn,
                          {
                            backgroundColor: selected ? colors.accent : colors.surfaceMuted,
                            borderRadius: radius,
                            borderWidth: isZine ? 1.5 : 0,
                            borderColor: '#0D0D0D',
                          },
                        ]}
                      >
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.choiceText,
                            { color: selected ? colors.accentText : colors.textPrimary },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* 10 Skins Grid */}
              <View style={[surface.cardStyle, styles.card]}>
                <View style={styles.cardHeaderRow}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                    {isZh ? '界面皮肤（10 套实时切换）' : 'VISUAL SKINS (10 LIVE THEMES)'}
                  </Text>
                  <Text style={[styles.miniAccent, { color: colors.accent }]}>
                    {activeSkinMeta.code} {isZh ? activeSkinMeta.shortZh : activeSkinMeta.shortEn}
                  </Text>
                </View>
                <View style={styles.skinGrid}>
                  {THEME_SKINS.map((skin) => {
                    const selected = skin.id === skinId;
                    return (
                      <Pressable
                        key={skin.id}
                        onPress={() => setSkinId(skin.id)}
                        style={[
                          styles.skinPill,
                          {
                            backgroundColor: selected ? colors.accentSoft : colors.surfaceMuted,
                            borderColor: selected ? (isZine ? '#0D0D0D' : colors.accent) : hairline,
                            borderWidth: selected ? 1.5 : StyleSheet.hairlineWidth,
                            borderRadius: pillRadius,
                          },
                        ]}
                      >
                        <View style={styles.swatchRow}>
                          <View style={[styles.swatchDot, { backgroundColor: skin.swatches[0] }]} />
                          <View style={[styles.swatchDot, styles.swatchDotOverlap, { backgroundColor: skin.swatches[3] }]} />
                        </View>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.skinLabel,
                            { color: colors.textPrimary, fontWeight: selected ? '700' : '500' },
                          ]}
                        >
                          {skin.code} {isZh ? skin.shortZh : skin.shortEn}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </View>
          )}

          {/* STEP 2: Runner Profile, Pace Anchor & Optional Shoe */}
          {step === 1 && (
            <View style={styles.stepStack}>
              <Text style={[styles.stepTitle, { color: colors.textPrimary, fontFamily: surface.displayFontFamily }]}>
                {isZh ? '建立你的跑者档案与配速带' : 'Runner Profile & Pace Anchor'}
              </Text>
              <Text style={[styles.stepDesc, { color: colors.textSecondary }]}>
                {isZh
                  ? '输入任意一项近期成绩或直接填 VDOT，系统将实时推算你的科学训练配速区间。'
                  : 'Enter a recent race time or your VDOT to calculate personalized E/M/T/I/R training paces.'}
              </Text>

              <View style={[surface.cardStyle, styles.card]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '跑者昵称' : 'NICKNAME'}
                </Text>
                <TextInput
                  value={displayName}
                  onChangeText={setDisplayName}
                  placeholder={isZh ? '例如：陈跑跑 / Powen' : 'e.g. Alex'}
                  placeholderTextColor={colors.textMuted}
                  style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius }]}
                />

                {/* Anchor mode toggle */}
                <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
                  {isZh ? '跑力 VDOT 计算方式' : 'FITNESS ANCHOR METHOD'}
                </Text>
                <View style={styles.twoColRow}>
                  <Pressable
                    onPress={() => setAnchorMode('race')}
                    style={[
                      styles.choiceBtn,
                      {
                        backgroundColor: anchorMode === 'race' ? colors.accent : colors.surfaceMuted,
                        borderRadius: radius,
                      },
                    ]}
                  >
                    <Text style={[styles.choiceText, { color: anchorMode === 'race' ? colors.accentText : colors.textPrimary }]}>
                      {isZh ? '按近期成绩推算' : 'From Recent Race'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setAnchorMode('vdot')}
                    style={[
                      styles.choiceBtn,
                      {
                        backgroundColor: anchorMode === 'vdot' ? colors.accent : colors.surfaceMuted,
                        borderRadius: radius,
                      },
                    ]}
                  >
                    <Text style={[styles.choiceText, { color: anchorMode === 'vdot' ? colors.accentText : colors.textPrimary }]}>
                      {isZh ? '直接填 VDOT' : 'Enter VDOT'}
                    </Text>
                  </Pressable>
                </View>

                {anchorMode === 'race' ? (
                  <View style={{ marginTop: 12, gap: 10 }}>
                    <View style={styles.fourColRow}>
                      {RACE_OPTIONS.map((opt) => {
                        const active = raceCategory === opt.key;
                        return (
                          <Pressable
                            key={opt.key}
                            onPress={() => setRaceCategory(opt.key)}
                            style={[
                              styles.miniChip,
                              {
                                backgroundColor: active ? colors.accentSoft : colors.surfaceMuted,
                                borderColor: active ? colors.accent : hairline,
                                borderWidth: 1,
                                borderRadius: pillRadius,
                              },
                            ]}
                          >
                            <Text style={[styles.miniChipText, { color: active ? colors.accent : colors.textSecondary }]}>
                              {isZh ? opt.labelZh : opt.labelEn}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    <TextInput
                      value={raceTimeText}
                      onChangeText={(txt) => setRaceTimeText(formatDigitsAsDuration(txt))}
                      placeholder={
                        isZh
                          ? `直接打数字自动补冒号，如 ${RACE_OPTIONS.find((r) => r.key === raceCategory)?.placeholder.replace(/:/g, '') ?? '4630'} → ${RACE_OPTIONS.find((r) => r.key === raceCategory)?.placeholder ?? '46:30'}（选填）`
                          : `Digits only e.g. ${RACE_OPTIONS.find((r) => r.key === raceCategory)?.placeholder.replace(/:/g, '') ?? '4630'} -> ${RACE_OPTIONS.find((r) => r.key === raceCategory)?.placeholder ?? '46:30'} (optional)`
                      }
                      placeholderTextColor={colors.textMuted}
                      keyboardType="number-pad"
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderRadius: radius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                    {parsedRaceSec ? (
                      <Pressable
                        onPress={() => setSaveRaceToPrWall((v) => !v)}
                        style={styles.checkRow}
                      >
                        <Ionicons
                          name={saveRaceToPrWall ? 'checkbox' : 'square-outline'}
                          size={18}
                          color={colors.accent}
                        />
                        <Text style={[styles.checkLabel, { color: colors.textSecondary }]}>
                          {isZh ? '同时将此成绩写入个人 PR 墙' : 'Also save this result to my PR Wall'}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : (
                  <View style={{ marginTop: 12 }}>
                    <TextInput
                      value={vdotInput}
                      onChangeText={setVdotInput}
                      keyboardType="decimal-pad"
                      placeholder="45.0"
                      placeholderTextColor={colors.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderRadius: radius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                  </View>
                )}

                {/* Live VDOT Pace Preview */}
                <View style={[styles.zonesBox, { backgroundColor: colors.surfaceMuted, borderRadius: radius }]}>
                  <View style={styles.cardHeaderRow}>
                    <Text style={[styles.zonesHeading, { color: colors.textPrimary }]}>
                      {isZh ? `当前推算跑力 VDOT ${computedVdot.toFixed(1)}` : `Estimated VDOT ${computedVdot.toFixed(1)}`}
                    </Text>
                    <Text style={[styles.zonesSub, { color: colors.textMuted }]}>
                      {isZh ? '实时训练配速' : 'Live Zones'}
                    </Text>
                  </View>
                  <View style={styles.zonesRow}>
                    {(['E', 'M', 'T', 'I'] as const).map((z) => (
                      <View key={z} style={styles.zoneItem}>
                        <Text style={[styles.zoneCode, { color: colors.accent }]}>{z}</Text>
                        <Text style={[styles.zonePace, { color: colors.textPrimary, fontFamily: typography.mono.fontFamily }]}>
                          {formatPaceRange(previewZones.zones[z], unitSystem, false)}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>

                {/* Optional Heart Rate */}
                <View style={[styles.twoColRow, { marginTop: 14 }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '最大心率（可选）' : 'MAX HR (OPT.)'}
                    </Text>
                    <TextInput
                      value={maxHrText}
                      onChangeText={setMaxHrText}
                      keyboardType="number-pad"
                      placeholder="190"
                      placeholderTextColor={colors.textMuted}
                      style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius, fontFamily: typography.mono.fontFamily }]}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '静息心率（可选）' : 'REST HR (OPT.)'}
                    </Text>
                    <TextInput
                      value={restingHrText}
                      onChangeText={setRestingHrText}
                      keyboardType="number-pad"
                      placeholder="52"
                      placeholderTextColor={colors.textMuted}
                      style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius, fontFamily: typography.mono.fontFamily }]}
                    />
                  </View>
                </View>
              </View>

              {/* Optional First Shoe */}
              <View style={[surface.cardStyle, styles.card]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '添加第一双主力跑鞋（可选，后续导入计划也可自动创建）' : 'PRIMARY RUNNING SHOE (OPTIONAL)'}
                </Text>
                <View style={styles.twoColRow}>
                  <TextInput
                    value={shoeName}
                    onChangeText={setShoeName}
                    placeholder={isZh ? '型号（如：飞影 PB / Superblast）' : 'Model (e.g. Superblast 2)'}
                    placeholderTextColor={colors.textMuted}
                    style={[styles.input, { flex: 1.5, backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius }]}
                  />
                  <TextInput
                    value={shoeBrand}
                    onChangeText={setShoeBrand}
                    placeholder={isZh ? '品牌' : 'Brand'}
                    placeholderTextColor={colors.textMuted}
                    style={[styles.input, { flex: 1, backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius }]}
                  />
                </View>
                {shoeName.trim().length > 0 ? (
                  <View style={[styles.twoColRow, { marginTop: 10 }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                        {isZh ? `已有里程 (${unitSystem === 'imperial' ? '英里' : '公里'})` : `INITIAL (${unitSystem === 'imperial' ? 'MI' : 'KM'})`}
                      </Text>
                      <TextInput
                        value={shoeInitKm}
                        onChangeText={setShoeInitKm}
                        keyboardType="decimal-pad"
                        style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius, fontFamily: typography.mono.fontFamily }]}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                        {isZh ? `退役预警 (${unitSystem === 'imperial' ? '英里' : '公里'})` : `ALERT LIMIT (${unitSystem === 'imperial' ? 'MI' : 'KM'})`}
                      </Text>
                      <TextInput
                        value={shoeMaxKm}
                        onChangeText={setShoeMaxKm}
                        keyboardType="decimal-pad"
                        style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius, fontFamily: typography.mono.fontFamily }]}
                      />
                    </View>
                  </View>
                ) : null}
              </View>
            </View>
          )}

          {/* STEP 3: Optional AI Provider & Self-Hosted Sync */}
          {step === 2 && (
            <View style={styles.stepStack}>
              <Text style={[styles.stepTitle, { color: colors.textPrimary, fontFamily: surface.displayFontFamily }]}>
                {isZh ? '连接 AI 模型与私有同步（可跳过）' : 'Connect AI & Sync (Optional)'}
              </Text>
              <Text style={[styles.stepDesc, { color: colors.textSecondary }]}>
                {isZh
                  ? '支持接入你自己的本地大模型（Strata / Ollama / LM Studio）、Tailscale 网关或云端 API；也可以先跳过，随时使用免配置提示词导入计划。'
                  : 'Connect your own local LLM (Strata / Ollama / LM Studio), Tailscale gateway, or cloud API — or skip for now and use copy-paste prompts anytime.'}
              </Text>

              {/* AI Provider Card */}
              <View style={[surface.cardStyle, styles.card]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '快捷填充模板' : 'QUICK TEMPLATES'}
                </Text>
                <View style={styles.fourColRow}>
                  {QUICK_AI_TEMPLATES.map((tpl) => (
                    <Pressable
                      key={tpl.id}
                      onPress={() => handleApplyAiTemplate(tpl)}
                      style={[
                        styles.miniChip,
                        {
                          backgroundColor: colors.surfaceMuted,
                          borderColor: hairline,
                          borderWidth: 1,
                          borderRadius: pillRadius,
                        },
                      ]}
                    >
                      <Text numberOfLines={1} style={[styles.miniChipText, { color: colors.textPrimary }]}>
                        {isZh ? tpl.labelZh : tpl.labelEn}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 12 }]}>
                  {isZh ? '接口协议' : 'PROTOCOL'}
                </Text>
                <View style={styles.threeColRow}>
                  {(
                    [
                      { key: 'openai_compat', label: isZh ? 'OpenAI 兼容' : 'OpenAI-Compat' },
                      { key: 'gemini', label: 'Gemini' },
                      { key: 'anthropic', label: 'Anthropic' },
                    ] as const
                  ).map((opt) => {
                    const active = aiProtocol === opt.key;
                    return (
                      <Pressable
                        key={opt.key}
                        onPress={() => setAiProtocol(opt.key)}
                        style={[
                          styles.choiceBtn,
                          {
                            backgroundColor: active ? colors.accent : colors.surfaceMuted,
                            borderRadius: radius,
                          },
                        ]}
                      >
                        <Text numberOfLines={1} style={[styles.choiceText, { color: active ? colors.accentText : colors.textPrimary }]}>
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 12 }]}>
                  {isZh ? '显示名称' : 'DISPLAY NAME'}
                </Text>
                <TextInput
                  value={aiName}
                  onChangeText={setAiName}
                  placeholder={isZh ? '如：Desktop Qwen4 Strata' : 'e.g. Desktop Local LLM'}
                  placeholderTextColor={colors.textMuted}
                  style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius }]}
                />

                <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 10 }]}>
                  {isZh ? '接口地址 (Base URL)' : 'BASE URL'}
                </Text>
                <TextInput
                  value={aiBaseUrl}
                  onChangeText={setAiBaseUrl}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  placeholder="https://your-host.ts.net:10012/v1"
                  placeholderTextColor={colors.textMuted}
                  style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius, fontFamily: typography.mono.fontFamily }]}
                />

                <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 10 }]}>
                  {isZh ? '模型名称 (Model ID)' : 'MODEL ID'}
                </Text>
                <TextInput
                  value={aiModelId}
                  onChangeText={setAiModelId}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="qwen4-35b-a3b-compact / gpt-4o-mini"
                  placeholderTextColor={colors.textMuted}
                  style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius, fontFamily: typography.mono.fontFamily }]}
                />

                <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 10 }]}>
                  {isZh
                    ? `API Key${isLocalAi ? '（私网 / 本地模型可留空）' : '（可选）'}`
                    : `API KEY${isLocalAi ? ' (OPTIONAL FOR LOCAL/PRIVATE)' : ''}`}
                </Text>
                <TextInput
                  value={aiApiKey}
                  onChangeText={setAiApiKey}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  placeholder={isZh ? '本地 / Tailscale 私网无需填写' : 'Leave blank for local/Tailscale LLM'}
                  placeholderTextColor={colors.textMuted}
                  style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius, fontFamily: typography.mono.fontFamily }]}
                />

                <Pressable
                  onPress={() => void handleTestAi()}
                  disabled={aiTesting}
                  style={[
                    styles.secondaryBtn,
                    { backgroundColor: colors.surfaceMuted, borderColor: hairline, borderWidth: 1, borderRadius: radius, marginTop: 12 },
                  ]}
                >
                  {aiTesting ? (
                    <ActivityIndicator size="small" color={colors.accent} />
                  ) : (
                    <Text style={[styles.secondaryBtnText, { color: colors.accent }]}>
                      {isZh ? '测试 AI 连通性' : 'Test AI Connection'}
                    </Text>
                  )}
                </Pressable>

                {aiTestResult ? (
                  <View
                    style={[
                      styles.feedbackBox,
                      {
                        backgroundColor: aiTestResult.ok ? colors.emeraldSoft : colors.dangerSoft,
                        borderRadius: radius,
                      },
                    ]}
                  >
                    <Text style={[styles.feedbackText, { color: aiTestResult.ok ? colors.success : colors.danger }]}>
                      {aiTestResult.ok ? '✓ ' : '! '}
                      {aiTestResult.message}
                      {aiTestResult.latencyMs > 0 ? ` (${aiTestResult.latencyMs}ms)` : ''}
                    </Text>
                  </View>
                ) : null}
              </View>

              {/* Optional Self-Hosted Sync Drawer */}
              <View style={[surface.cardStyle, styles.card]}>
                <Pressable
                  onPress={() => setSyncExpanded((v) => !v)}
                  style={styles.cardHeaderRow}
                >
                  <Text style={[styles.fieldLabel, { color: colors.textPrimary, marginBottom: 0 }]}>
                    {isZh ? '自托管跨设备同步（可选 · 支持直接拉取旧备份）' : 'SELF-HOSTED SYNC (OPTIONAL)'}
                  </Text>
                  <Text style={[styles.miniAccent, { color: colors.accent }]}>
                    {syncExpanded ? (isZh ? '收起 ▴' : 'Hide ▴') : isZh ? '展开 ▾' : 'Expand ▾'}
                  </Text>
                </Pressable>

                {syncExpanded ? (
                  <View style={{ marginTop: 12, gap: 10 }}>
                    <TextInput
                      value={syncUrl}
                      onChangeText={setSyncUrl}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      placeholder={isZh ? '同步服务器地址，如 https://homelab.ts.net:10012' : 'https://my-hub.ts.net:10012'}
                      placeholderTextColor={colors.textMuted}
                      style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius, fontFamily: typography.mono.fontFamily }]}
                    />
                    <TextInput
                      value={syncToken}
                      onChangeText={setSyncToken}
                      autoCapitalize="none"
                      autoCorrect={false}
                      secureTextEntry
                      placeholder={isZh ? '访问令牌 (Bearer Token)' : 'Bearer Token'}
                      placeholderTextColor={colors.textMuted}
                      style={[styles.input, { backgroundColor: colors.surfaceMuted, color: colors.textPrimary, borderRadius: radius, fontFamily: typography.mono.fontFamily }]}
                    />
                    <View style={styles.twoColRow}>
                      <Pressable
                        onPress={() => void handleTestSync()}
                        disabled={syncBusy !== null}
                        style={[styles.secondaryBtn, { flex: 1, backgroundColor: colors.surfaceMuted, borderColor: hairline, borderWidth: 1, borderRadius: radius }]}
                      >
                        {syncBusy === 'test' ? (
                          <ActivityIndicator size="small" color={colors.accent} />
                        ) : (
                          <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                            {isZh ? '测试连接' : 'Test Sync'}
                          </Text>
                        )}
                      </Pressable>
                      <Pressable
                        onPress={() => void handlePullFromSync()}
                        disabled={syncBusy !== null}
                        style={[styles.secondaryBtn, { flex: 1, backgroundColor: colors.accentSoft, borderRadius: radius }]}
                      >
                        {syncBusy === 'pull' ? (
                          <ActivityIndicator size="small" color={colors.accent} />
                        ) : (
                          <Text style={[styles.secondaryBtnText, { color: isZine ? colors.textPrimary : colors.accent }]}>
                            {isZh ? '拉取云端备份' : 'Pull Backup'}
                          </Text>
                        )}
                      </Pressable>
                    </View>
                    {syncFeedback ? (
                      <View
                        style={[
                          styles.feedbackBox,
                          {
                            backgroundColor: syncFeedback.kind === 'success' ? colors.emeraldSoft : colors.dangerSoft,
                            borderRadius: radius,
                          },
                        ]}
                      >
                        <Text style={[styles.feedbackText, { color: syncFeedback.kind === 'success' ? colors.success : colors.danger }]}>
                          {syncFeedback.kind === 'success' ? '✓ ' : '! '}
                          {syncFeedback.text}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
            </View>
          )}

          {/* STEP 4: Ready Summary & Clean Launch */}
          {step === 3 && (
            <View style={styles.stepStack}>
              <Text style={[styles.stepTitle, { color: colors.textPrimary, fontFamily: surface.displayFontFamily }]}>
                {isZh ? '配置完成，开启正式训练' : 'All Set — Ready to Train'}
              </Text>
              <Text style={[styles.stepDesc, { color: colors.textSecondary }]}>
                {isUntouchedDemo
                  ? isZh
                    ? '检测到当前设备带有旧版演示数据，进入正式使用后会自动清空演示记录，只保留你刚刚填写的真实配置。'
                    : 'Legacy demo records detected — finishing setup will clear them and keep only your real profile.'
                  : isZh
                    ? '当前数据库干净无演示数据。你可以立即导入 JSON 课表、让 AI 生成周期计划，或导入历史跑步轨迹。'
                    : 'Your database starts completely clean with zero mock data. Import a JSON plan, generate one with AI, or import your run history.'}
              </Text>

              <View style={[surface.cardStyle, styles.card]}>
                <View style={styles.summaryRow}>
                  <Text style={[styles.summaryKey, { color: colors.textSecondary }]}>
                    {isZh ? '跑者与单位' : 'Runner & Units'}
                  </Text>
                  <Text style={[styles.summaryVal, { color: colors.textPrimary }]}>
                    {displayName.trim() || (isZh ? '跑者' : 'Runner')} ·{' '}
                    {unitSystem === 'metric' ? (isZh ? '公制 (公里)' : 'Metric (km)') : isZh ? '英制 (英里)' : 'Imperial (mi)'}
                  </Text>
                </View>
                <View style={[styles.summaryRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: hairline }]}>
                  <Text style={[styles.summaryKey, { color: colors.textSecondary }]}>
                    {isZh ? '跑力锚点与皮肤' : 'VDOT & Theme'}
                  </Text>
                  <Text style={[styles.summaryVal, { color: colors.textPrimary }]}>
                    VDOT {computedVdot.toFixed(1)} · {activeSkinMeta.code}{' '}
                    {isZh ? activeSkinMeta.shortZh : activeSkinMeta.shortEn}
                  </Text>
                </View>
                <View style={[styles.summaryRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: hairline }]}>
                  <Text style={[styles.summaryKey, { color: colors.textSecondary }]}>
                    {isZh ? '主力跑鞋' : 'Primary Shoe'}
                  </Text>
                  <Text style={[styles.summaryVal, { color: colors.textPrimary }]}>
                    {shoeName.trim() || (isZh ? '稍后添加 / 随计划自动创建' : 'Add later / auto-create')}
                  </Text>
                </View>
                <View style={[styles.summaryRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: hairline }]}>
                  <Text style={[styles.summaryKey, { color: colors.textSecondary }]}>
                    {isZh ? 'AI 模型网关' : 'AI Gateway'}
                  </Text>
                  <Text numberOfLines={1} style={[styles.summaryVal, { color: hasValidAiConfig ? colors.success : colors.textMuted }]}>
                    {hasValidAiConfig
                      ? `${aiName.trim() || aiModelId.trim()} (${aiModelId.trim()})`
                      : isZh
                        ? '暂未配置（可使用复制提示词）'
                        : 'Skipped (Prompt mode ready)'}
                  </Text>
                </View>
                <View style={[styles.summaryRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: hairline }]}>
                  <Text style={[styles.summaryKey, { color: colors.textSecondary }]}>
                    {isZh ? '自托管同步' : 'Self-Hosted Sync'}
                  </Text>
                  <Text numberOfLines={1} style={[styles.summaryVal, { color: syncUrl.trim() ? colors.success : colors.textMuted }]}>
                    {syncUrl.trim() ? (isZh ? '已配置' : 'Configured') : isZh ? '暂未配置' : 'Not set'}
                  </Text>
                </View>
              </View>

              {submitError ? (
                <View style={[styles.feedbackBox, { backgroundColor: colors.dangerSoft, borderRadius: radius }]}>
                  <Text style={[styles.feedbackText, { color: colors.danger }]}>! {submitError}</Text>
                </View>
              ) : null}

              <Pressable
                onPress={() => void handleCompleteCleanSetup('plan')}
                disabled={isSubmitting}
                style={[styles.primaryCta, { backgroundColor: colors.accent, borderRadius: radius }]}
              >
                {isSubmitting ? (
                  <ActivityIndicator size="small" color={colors.accentText} />
                ) : (
                  <Text style={[styles.primaryCtaText, { color: colors.accentText }]}>
                    {isZh ? '开始正式使用（进入训练计划）' : 'Start Training (Open Plan)'}
                  </Text>
                )}
              </Pressable>

              <Pressable
                onPress={() => void handleCompleteCleanSetup('settings')}
                disabled={isSubmitting}
                style={[
                  styles.secondaryBtn,
                  { backgroundColor: colors.surfaceMuted, borderColor: hairline, borderWidth: 1, borderRadius: radius },
                ]}
              >
                <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                  {isZh ? '先去导入历史数据（Strava ZIP / .gpx / .fit）' : 'Import Run History First (Strava / GPX / FIT)'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => void handleLoadDemoExplicit()}
                disabled={isSubmitting}
                style={styles.demoLinkBtn}
              >
                <Text style={[styles.demoLinkText, { color: colors.textMuted }]}>
                  {isZh ? '仅想先体验界面？点此载入示例演示数据' : 'Just exploring? Load sample demo dataset instead'}
                </Text>
              </Pressable>
            </View>
          )}
        </ScrollView>

        {/* Bottom Step Navigation Footer */}
        <View style={[styles.footer, { borderTopColor: hairline, backgroundColor: colors.bg }]}>
          {step > 0 ? (
            <Pressable
              onPress={() => setStep((s) => (s - 1) as StepIndex)}
              style={[styles.navBackBtn, { backgroundColor: colors.surfaceMuted, borderRadius: radius }]}
            >
              <Text style={[styles.navBackText, { color: colors.textPrimary }]}>
                {isZh ? '上一步' : 'Back'}
              </Text>
            </Pressable>
          ) : (
            <View style={{ width: 84 }} />
          )}

          {step < 3 ? (
            <Pressable
              onPress={() => setStep((s) => (s + 1) as StepIndex)}
              style={[styles.navNextBtn, { backgroundColor: colors.accent, borderRadius: radius }]}
            >
              <Text style={[styles.navNextText, { color: colors.accentText }]}>
                {step === 2 && !hasValidAiConfig && !syncUrl.trim()
                  ? isZh
                    ? '先跳过，下一步 →'
                    : 'Skip for Now →'
                  : isZh
                    ? '下一步 →'
                    : 'Continue →'}
              </Text>
            </Pressable>
          ) : null}
        </View>
        </KeyboardSafeView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  outerFrame: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  container: {
    flex: 1,
    width: '100%',
  },
  webShell: {
    maxWidth: 460,
    maxHeight: 920,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  topHeader: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  brandBadge: {
    width: 32,
    height: 32,
    borderRadius: 9,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandTitle: {
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  brandSub: {
    fontSize: 11,
    marginTop: 1,
  },
  stepCounter: {
    fontSize: 12,
    fontWeight: '700',
  },
  progressTrack: {
    flexDirection: 'row',
    gap: 6,
  },
  progressCol: {
    flex: 1,
    gap: 4,
  },
  progressBar: {
    height: 3,
    borderRadius: 99,
  },
  progressLabel: {
    fontSize: 10,
    textAlign: 'center',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 18,
    paddingBottom: 32,
  },
  stepStack: {
    gap: 14,
  },
  stepTitle: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  stepDesc: {
    fontSize: 13,
    lineHeight: 19,
  },
  card: {
    padding: 14,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
    marginBottom: 6,
  },
  miniAccent: {
    fontSize: 12,
    fontWeight: '700',
  },
  twoColRow: {
    flexDirection: 'row',
    gap: 8,
  },
  threeColRow: {
    flexDirection: 'row',
    gap: 6,
  },
  fourColRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  choiceBtn: {
    flex: 1,
    paddingVertical: 11,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceText: {
    fontSize: 13,
    fontWeight: '700',
  },
  miniChip: {
    paddingVertical: 7,
    paddingHorizontal: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  skinGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 6,
  },
  skinPill: {
    width: '48.5%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 9,
    paddingHorizontal: 10,
  },
  swatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  swatchDot: {
    width: 11,
    height: 11,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(128,128,128,0.35)',
  },
  swatchDotOverlap: {
    marginLeft: -4,
  },
  skinLabel: {
    fontSize: 12,
    flex: 1,
  },
  input: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  checkLabel: {
    fontSize: 12,
  },
  zonesBox: {
    marginTop: 14,
    padding: 12,
    gap: 8,
  },
  zonesHeading: {
    fontSize: 13,
    fontWeight: '700',
  },
  zonesSub: {
    fontSize: 11,
  },
  zonesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  zoneItem: {
    width: '47%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  zoneCode: {
    fontSize: 12,
    fontWeight: '800',
    width: 14,
  },
  zonePace: {
    fontSize: 12,
  },
  secondaryBtn: {
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  primaryCta: {
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryCtaText: {
    fontSize: 15,
    fontWeight: '800',
  },
  demoLinkBtn: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  demoLinkText: {
    fontSize: 12,
    textDecorationLine: 'underline',
  },
  feedbackBox: {
    marginTop: 8,
    padding: 10,
  },
  feedbackText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    gap: 10,
  },
  summaryKey: {
    fontSize: 12,
    fontWeight: '600',
  },
  summaryVal: {
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
    textAlign: 'right',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  navBackBtn: {
    paddingVertical: 11,
    paddingHorizontal: 18,
  },
  navBackText: {
    fontSize: 14,
    fontWeight: '700',
  },
  navNextBtn: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 18,
    alignItems: 'center',
  },
  navNextText: {
    fontSize: 14,
    fontWeight: '800',
  },
});
