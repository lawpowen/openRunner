import React, { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  STANDARD_DISTANCES,
  calculatePaceZonesFromThreshold,
  calculatePaceZonesFromVdot,
  calculateVdotFromRace,
  estimateThresholdPaceFromVdot,
  estimateVdotFromThresholdPace,
  formatDuration,
  formatPace,
  formatPaceRange,
  parsePaceString,
  type DistanceCategory,
  type PersonalRecord,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { formatIsoDateLocal, formatShortDate, parseRaceTimeString } from './statsHelpers';

const PR_CATEGORIES: readonly DistanceCategory[] = ['5K', '10K', 'HM', 'FM'];
const PREVIEW_ZONES = ['E', 'M', 'T', 'I', 'R'] as const;

export interface PrWallSectionProps {
  onSelectActivity?: (activityId: string) => void;
}

interface AnchorUpdatePromptState {
  category: DistanceCategory;
  formattedTime: string;
  newVdot: number;
  oldVdot: number;
}

export function PrWallSection({ onSelectActivity }: PrWallSectionProps): React.ReactElement {
  const {
    prs,
    profile,
    unitSystem,
    locale,
    theme,
    t,
    upsertPr,
    updateProfile,
  } = useApp();

  // Best PR per category
  const bestPrByCategory = useMemo(() => {
    const map: Partial<Record<DistanceCategory, PersonalRecord>> = {};
    for (const pr of prs) {
      const existing = map[pr.distanceCategory];
      if (!existing || pr.durationSec < existing.durationSec) {
        map[pr.distanceCategory] = pr;
      }
    }
    return map;
  }, [prs]);

  // Pace zones derived consistently with resolvePlanPaceZones (threshold override if set, else VDOT)
  const paceZones = useMemo(() => {
    if (
      profile.thresholdPaceSecPerKm !== undefined &&
      Number.isFinite(profile.thresholdPaceSecPerKm) &&
      profile.thresholdPaceSecPerKm > 0
    ) {
      return calculatePaceZonesFromThreshold(profile.thresholdPaceSecPerKm);
    }
    return calculatePaceZonesFromVdot(Math.max(25, Math.min(85, profile.fitnessVdot || 45)));
  }, [profile.fitnessVdot, profile.thresholdPaceSecPerKm]);

  // Manual Race PR Modal state
  const [prModalVisible, setPrModalVisible] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<DistanceCategory>('10K');
  const [timeInput, setTimeInput] = useState('');
  const [raceNameInput, setRaceNameInput] = useState('');
  const [dateInput, setDateInput] = useState(() => formatIsoDateLocal(new Date()));
  const [prFormError, setPrFormError] = useState<string | null>(null);
  const [isSavingPr, setIsSavingPr] = useState(false);

  // Fitness Anchor prompt after logging a faster PR
  const [anchorPrompt, setAnchorPrompt] = useState<AnchorUpdatePromptState | null>(null);

  // Inline Fitness Anchor Editor state
  const [isEditingAnchor, setIsEditingAnchor] = useState(false);
  const [vdotDraft, setVdotDraft] = useState(String(profile.fitnessVdot));
  const [thresholdDraft, setThresholdDraft] = useState(() =>
    formatPace(
      profile.thresholdPaceSecPerKm ?? estimateThresholdPaceFromVdot(profile.fitnessVdot),
      unitSystem,
      false,
    ),
  );
  const [anchorEditError, setAnchorEditError] = useState<string | null>(null);

  const openPrModal = (category: DistanceCategory = '5K') => {
    setSelectedCategory(category);
    setTimeInput('');
    setRaceNameInput('');
    setDateInput(formatIsoDateLocal(new Date()));
    setPrFormError(null);
    setPrModalVisible(true);
  };

  const openAnchorEditor = () => {
    const thresholdSec =
      profile.thresholdPaceSecPerKm ?? estimateThresholdPaceFromVdot(profile.fitnessVdot);
    setVdotDraft(profile.fitnessVdot.toFixed(1));
    setThresholdDraft(formatPace(thresholdSec, unitSystem, false));
    setAnchorEditError(null);
    setIsEditingAnchor(true);
  };

  // Live preview inside the Log Official Race PR modal
  const prLivePreview = useMemo(() => {
    const durationSec = parseRaceTimeString(timeInput);
    if (!durationSec) return null;
    const distanceMeters = STANDARD_DISTANCES[selectedCategory];
    const avgPaceSecPerKm = Math.round(durationSec / (distanceMeters / 1000));
    if (avgPaceSecPerKm < 130 || avgPaceSecPerKm > 900) return null;
    try {
      const vdot = Math.round(calculateVdotFromRace(distanceMeters, durationSec) * 10) / 10;
      return { durationSec, distanceMeters, avgPaceSecPerKm, vdot };
    } catch {
      return null;
    }
  }, [timeInput, selectedCategory]);

  const handleSaveManualPr = async () => {
    if (!prLivePreview) {
      setPrFormError(
        locale === 'zh-CN'
          ? '请输入有效完赛时间（例如 19:45 或 1:31:20）'
          : 'Enter a valid chip time (e.g. 19:45 or 1:31:20).',
      );
      return;
    }
    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())
      ? dateInput.trim()
      : formatIsoDateLocal(new Date());

    setIsSavingPr(true);
    try {
      const existingBest = bestPrByCategory[selectedCategory];
      const newPr: PersonalRecord = {
        id: `pr-${selectedCategory.toLowerCase()}-race-${Date.now()}`,
        distanceCategory: selectedCategory,
        distanceMeters: prLivePreview.distanceMeters,
        durationSec: prLivePreview.durationSec,
        avgPaceSecPerKm: prLivePreview.avgPaceSecPerKm,
        estimatedVdot: prLivePreview.vdot,
        achievedAt: `${cleanDate}T08:00:00.000Z`,
        source: 'manual_race',
        raceName:
          raceNameInput.trim() ||
          (locale === 'zh-CN' ? `${selectedCategory} 正式比赛` : `Official ${selectedCategory} Race`),
        isAllTimeBest: !existingBest || prLivePreview.durationSec < existingBest.durationSec,
      };

      await upsertPr(newPr);
      setPrModalVisible(false);

      // Prompt user to update Fitness Anchor if new PR VDOT exceeds current anchor!
      if (prLivePreview.vdot > Math.round(profile.fitnessVdot * 10) / 10) {
        setAnchorPrompt({
          category: selectedCategory,
          formattedTime: formatDuration(prLivePreview.durationSec),
          newVdot: prLivePreview.vdot,
          oldVdot: Math.round(profile.fitnessVdot * 10) / 10,
        });
      }
    } finally {
      setIsSavingPr(false);
    }
  };

  const handleConfirmAnchorUpdate = async () => {
    if (!anchorPrompt) return;
    const nextVdot = anchorPrompt.newVdot;
    await updateProfile({
      fitnessVdot: nextVdot,
      thresholdPaceSecPerKm: estimateThresholdPaceFromVdot(nextVdot),
    });
    setAnchorPrompt(null);
  };

  const handleStepVdot = async (delta: number) => {
    const next = Math.max(25, Math.min(85, Math.round((profile.fitnessVdot + delta) * 10) / 10));
    const threshold = estimateThresholdPaceFromVdot(next);
    setVdotDraft(next.toFixed(1));
    setThresholdDraft(formatPace(threshold, unitSystem, false));
    await updateProfile({
      fitnessVdot: next,
      thresholdPaceSecPerKm: threshold,
    });
  };

  const handleVdotInputChange = (val: string) => {
    setVdotDraft(val);
    setAnchorEditError(null);
    const num = Number(val);
    if (Number.isFinite(num) && num >= 25 && num <= 85) {
      const th = estimateThresholdPaceFromVdot(num);
      setThresholdDraft(formatPace(th, unitSystem, false));
    }
  };

  const handleThresholdInputChange = (val: string) => {
    setThresholdDraft(val);
    setAnchorEditError(null);
    const parsedSecPerKm = parsePaceString(val, unitSystem);
    if (parsedSecPerKm !== null && parsedSecPerKm >= 150 && parsedSecPerKm <= 600) {
      const estVdot = Math.round(estimateVdotFromThresholdPace(parsedSecPerKm) * 10) / 10;
      if (estVdot >= 25 && estVdot <= 85) {
        setVdotDraft(estVdot.toFixed(1));
      }
    }
  };

  const handleSaveAnchorEdits = async () => {
    const numVdot = Number(vdotDraft);
    const parsedThreshold = parsePaceString(thresholdDraft, unitSystem);

    if (!Number.isFinite(numVdot) || numVdot < 25 || numVdot > 85) {
      setAnchorEditError(
        locale === 'zh-CN' ? 'VDOT 必须在 25 到 85 之间' : 'VDOT must be between 25.0 and 85.0.',
      );
      return;
    }

    const cleanVdot = Math.round(numVdot * 10) / 10;
    const cleanThreshold =
      parsedThreshold !== null && parsedThreshold >= 150 && parsedThreshold <= 600
        ? Math.round(parsedThreshold)
        : estimateThresholdPaceFromVdot(cleanVdot);

    await updateProfile({
      fitnessVdot: cleanVdot,
      thresholdPaceSecPerKm: cleanThreshold,
    });
    setIsEditingAnchor(false);
  };

  const getSourceMeta = (source: PersonalRecord['source']) => {
    if (source === 'manual_race') {
      return {
        label: t('stats.verifiedRace'),
        icon: 'ribbon-outline' as const,
        color: theme.colors.emerald,
        bg: theme.colors.emeraldSoft,
      };
    }
    if (source === 'imported_gpx') {
      return {
        label: t('stats.importedGpx'),
        icon: 'cloud-download-outline' as const,
        color: theme.colors.sky,
        bg: theme.colors.skySoft,
      };
    }
    return {
      label: t('stats.gpsAuto'),
      icon: 'navigate-outline' as const,
      color: theme.colors.amber,
      bg: theme.colors.amberSoft,
    };
  };

  const currentThresholdSec =
    profile.thresholdPaceSecPerKm ?? paceZones.thresholdPaceSecPerKm;

  return (
    <View style={styles.container}>
      {/* Section Header */}
      <View style={styles.sectionHeader}>
        <View style={styles.sectionTitleBlock}>
          <Text style={[theme.typography.h2, { color: theme.colors.textPrimary }]}>
            {t('stats.allTimeBests')}
          </Text>
          <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
            {locale === 'zh-CN'
              ? '历史最佳独立存档 · 不盲目覆盖训练配速'
              : 'Verified race & GPS records decoupled from daily paces'}
          </Text>
        </View>
        <Pressable
          onPress={() => openPrModal('5K')}
          style={({ pressed }) => [
            styles.logPrBtn,
            {
              backgroundColor: pressed ? theme.colors.accentPressed : theme.colors.accent,
            },
          ]}
        >
          <Ionicons name="add" size={16} color="#FFFFFF" />
          <Text style={[theme.typography.captionStrong, { color: '#FFFFFF' }]}>
            {t('stats.addManualPr')}
          </Text>
        </Pressable>
      </View>

      {/* 2x2 PR Card Grid */}
      <View style={styles.prGrid}>
        {PR_CATEGORIES.map((category) => {
          const pr = bestPrByCategory[category];
          const sourceMeta = pr ? getSourceMeta(pr.source) : null;

          return (
            <Pressable
              key={category}
              onPress={() => {
                if (pr?.activityId && onSelectActivity) {
                  onSelectActivity(pr.activityId);
                } else {
                  openPrModal(category);
                }
              }}
              style={({ pressed }) => [
                styles.prCard,
                theme.shadows.card,
                {
                  backgroundColor: pr ? theme.colors.surface : theme.colors.surfaceMuted,
                  borderColor: pr ? theme.colors.border : theme.colors.borderStrong,
                  borderStyle: pr ? 'solid' : 'dashed',
                  borderRadius: theme.radius.md,
                  opacity: pressed ? 0.88 : 1,
                },
              ]}
            >
              {/* Top Row: Category + VDOT Badge */}
              <View style={styles.prCardTop}>
                <View
                  style={[
                    styles.catBadge,
                    {
                      backgroundColor: pr ? theme.colors.accentSoft : theme.colors.surfaceElevated,
                      borderColor: pr ? theme.colors.accentBorder : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      theme.typography.captionStrong,
                      { color: pr ? theme.colors.accentText : theme.colors.textMuted },
                    ]}
                  >
                    {category}
                  </Text>
                </View>

                {pr && (
                  <View
                    style={[
                      styles.vdotBadge,
                      {
                        backgroundColor: theme.colors.skySoft,
                      },
                    ]}
                  >
                    <Text style={[theme.typography.micro, { color: theme.colors.sky }]}>
                      VDOT {pr.estimatedVdot.toFixed(1)}
                    </Text>
                  </View>
                )}
              </View>

              {pr && sourceMeta ? (
                <>
                  {/* Hero Time */}
                  <Text
                    style={[
                      theme.typography.h1,
                      styles.prTime,
                      { color: theme.colors.textPrimary },
                    ]}
                  >
                    {formatDuration(pr.durationSec)}
                  </Text>

                  {/* Avg Pace */}
                  <Text style={[theme.typography.mono, { color: theme.colors.textSecondary }]}>
                    {formatPace(pr.avgPaceSecPerKm, unitSystem)}
                  </Text>

                  {/* Source Tag */}
                  <View style={[styles.sourceTag, { backgroundColor: sourceMeta.bg }]}>
                    <Ionicons name={sourceMeta.icon} size={11} color={sourceMeta.color} />
                    <Text
                      numberOfLines={1}
                      style={[theme.typography.micro, { color: sourceMeta.color, flexShrink: 1 }]}
                    >
                      {sourceMeta.label}
                    </Text>
                  </View>

                  {/* Race Name & Date */}
                  <Text
                    numberOfLines={1}
                    style={[theme.typography.micro, { color: theme.colors.textMuted }]}
                  >
                    {pr.raceName ? `${pr.raceName} · ` : ''}
                    {formatShortDate(pr.achievedAt, locale)}
                  </Text>
                </>
              ) : (
                <View style={styles.emptyPrBody}>
                  <Ionicons name="trophy-outline" size={22} color={theme.colors.textMuted} />
                  <Text style={[theme.typography.captionStrong, { color: theme.colors.textSecondary }]}>
                    {locale === 'zh-CN' ? `录入 ${category} 成绩` : `Log ${category} PR`}
                  </Text>
                  <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                    {locale === 'zh-CN' ? '点击添加官方成绩' : 'Tap to log chip time'}
                  </Text>
                </View>
              )}
            </Pressable>
          );
        })}
      </View>

      {/* Current Fitness Anchor Card */}
      <View
        style={[
          styles.anchorCard,
          theme.shadows.card,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.accentBorder,
            borderRadius: theme.radius.lg,
          },
        ]}
      >
        <View style={styles.anchorHeader}>
          <View style={styles.anchorTitleRow}>
            <View style={[styles.anchorIconWrap, { backgroundColor: theme.colors.accentSoft }]}>
              <Ionicons name="speedometer-outline" size={18} color={theme.colors.accentText} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[theme.typography.h3, { color: theme.colors.textPrimary }]}>
                {t('stats.fitnessAnchor')}
              </Text>
              <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                {t('stats.fitnessAnchorDesc')}
              </Text>
            </View>
          </View>

          <Pressable
            onPress={() => (isEditingAnchor ? setIsEditingAnchor(false) : openAnchorEditor())}
            style={[
              styles.editAnchorBtn,
              {
                backgroundColor: theme.colors.surfaceElevated,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Ionicons
              name={isEditingAnchor ? 'close' : 'create-outline'}
              size={14}
              color={theme.colors.textPrimary}
            />
            <Text style={[theme.typography.captionStrong, { color: theme.colors.textPrimary }]}>
              {isEditingAnchor ? t('common.cancel') : t('common.edit')}
            </Text>
          </Pressable>
        </View>

        {/* Primary VDOT & Threshold Metrics + Quick Steppers */}
        <View style={styles.anchorMetricsRow}>
          <View
            style={[
              styles.anchorStatBox,
              { backgroundColor: theme.colors.surfaceMuted, borderColor: theme.colors.border },
            ]}
          >
            <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
              {t('stats.currentVdot')}
            </Text>
            <View style={styles.vdotStepperRow}>
              <Pressable
                onPress={() => void handleStepVdot(-0.5)}
                style={[styles.stepMiniBtn, { borderColor: theme.colors.borderStrong }]}
              >
                <Ionicons name="remove" size={14} color={theme.colors.textPrimary} />
              </Pressable>
              <Text
                style={[
                  theme.typography.h1,
                  { color: theme.colors.accentText, fontVariant: ['tabular-nums'] },
                ]}
              >
                {profile.fitnessVdot.toFixed(1)}
              </Text>
              <Pressable
                onPress={() => void handleStepVdot(0.5)}
                style={[styles.stepMiniBtn, { borderColor: theme.colors.borderStrong }]}
              >
                <Ionicons name="add" size={14} color={theme.colors.textPrimary} />
              </Pressable>
            </View>
          </View>

          <View
            style={[
              styles.anchorStatBox,
              { backgroundColor: theme.colors.surfaceMuted, borderColor: theme.colors.border },
            ]}
          >
            <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
              {t('stats.thresholdPace')}
            </Text>
            <Text
              style={[
                theme.typography.h2,
                { color: theme.colors.textPrimary, fontVariant: ['tabular-nums'], marginTop: 4 },
              ]}
            >
              {formatPace(currentThresholdSec, unitSystem)}
            </Text>
          </View>
        </View>

        {/* Inline Direct Edit Controls */}
        {isEditingAnchor && (
          <View
            style={[
              styles.anchorEditorBox,
              {
                backgroundColor: theme.colors.surfaceMuted,
                borderColor: theme.colors.borderStrong,
              },
            ]}
          >
            <View style={styles.anchorInputRow}>
              <View style={styles.anchorInputCol}>
                <Text style={[theme.typography.captionStrong, { color: theme.colors.textSecondary }]}>
                  VDOT
                </Text>
                <TextInput
                  value={vdotDraft}
                  onChangeText={handleVdotInputChange}
                  keyboardType="decimal-pad"
                  placeholder="49.5"
                  placeholderTextColor={theme.colors.textMuted}
                  style={[
                    styles.input,
                    {
                      backgroundColor: theme.colors.surface,
                      borderColor: theme.colors.borderStrong,
                      color: theme.colors.textPrimary,
                    },
                  ]}
                />
              </View>
              <View style={styles.anchorInputCol}>
                <Text style={[theme.typography.captionStrong, { color: theme.colors.textSecondary }]}>
                  {t('stats.thresholdPace')} ({unitSystem === 'imperial' ? 'min/mi' : 'min/km'})
                </Text>
                <TextInput
                  value={thresholdDraft}
                  onChangeText={handleThresholdInputChange}
                  placeholder={unitSystem === 'imperial' ? '6:50' : '4:15'}
                  placeholderTextColor={theme.colors.textMuted}
                  style={[
                    styles.input,
                    {
                      backgroundColor: theme.colors.surface,
                      borderColor: theme.colors.borderStrong,
                      color: theme.colors.textPrimary,
                    },
                  ]}
                />
              </View>
            </View>

            {anchorEditError && (
              <Text style={[theme.typography.caption, { color: theme.colors.danger }]}>
                {anchorEditError}
              </Text>
            )}

            <Pressable
              onPress={() => void handleSaveAnchorEdits()}
              style={[styles.primaryBtn, { backgroundColor: theme.colors.accent }]}
            >
              <Text style={[theme.typography.bodyStrong, { color: '#FFFFFF' }]}>
                {t('common.save')}
              </Text>
            </Pressable>
          </View>
        )}

        {/* Compact E / M / T / I / R Pace Zone Preview */}
        <View style={styles.zonesPreviewRow}>
          {PREVIEW_ZONES.map((zone) => {
            const zToken = theme.colors.paceZones[zone];
            const range = paceZones.zones[zone];
            return (
              <View
                key={zone}
                style={[
                  styles.zoneChip,
                  {
                    backgroundColor: zToken.bg,
                    borderColor: zToken.border,
                  },
                ]}
              >
                <Text style={[theme.typography.captionStrong, { color: zToken.fg }]}>{zone}</Text>
                <Text
                  numberOfLines={1}
                  style={[
                    theme.typography.micro,
                    { color: theme.colors.textPrimary, fontVariant: ['tabular-nums'] },
                  ]}
                >
                  {formatPaceRange(range, unitSystem, false)}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      {/* Log Official Race PR Modal */}
      <Modal
        visible={prModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPrModalVisible(false)}
      >
        <View style={[styles.modalBackdrop, { backgroundColor: theme.colors.overlay }]}>
          <View
            style={[
              styles.modalSheet,
              theme.shadows.elevated,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.borderStrong,
                borderRadius: theme.radius.xl,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[theme.typography.h2, { color: theme.colors.textPrimary }]}>
                {t('stats.addManualPr')}
              </Text>
              <Pressable onPress={() => setPrModalVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={22} color={theme.colors.textSecondary} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
              {/* Category Selector */}
              <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                {t('common.distance')}
              </Text>
              <View style={styles.categoryPickerRow}>
                {PR_CATEGORIES.map((cat) => {
                  const active = selectedCategory === cat;
                  return (
                    <Pressable
                      key={cat}
                      onPress={() => {
                        setSelectedCategory(cat);
                        setPrFormError(null);
                      }}
                      style={[
                        styles.catOption,
                        {
                          backgroundColor: active
                            ? theme.colors.accent
                            : theme.colors.surfaceMuted,
                          borderColor: active ? theme.colors.accent : theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          theme.typography.bodyStrong,
                          { color: active ? '#FFFFFF' : theme.colors.textPrimary },
                        ]}
                      >
                        {cat}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {/* Chip Time */}
              <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                {t('common.duration')} (mm:ss / hh:mm:ss)
              </Text>
              <TextInput
                value={timeInput}
                onChangeText={(txt) => {
                  setTimeInput(txt);
                  setPrFormError(null);
                }}
                placeholder={
                  selectedCategory === '5K'
                    ? '19:30'
                    : selectedCategory === '10K'
                      ? '40:45'
                      : selectedCategory === 'HM'
                        ? '1:30:15'
                        : '3:12:00'
                }
                placeholderTextColor={theme.colors.textMuted}
                style={[
                  styles.input,
                  theme.typography.monoStrong,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderColor: theme.colors.borderStrong,
                    color: theme.colors.textPrimary,
                  },
                ]}
              />

              {/* Live VDOT & Pace Preview */}
              {prLivePreview && (
                <View
                  style={[
                    styles.previewBanner,
                    {
                      backgroundColor: theme.colors.emeraldSoft,
                      borderColor: theme.colors.emerald,
                    },
                  ]}
                >
                  <Ionicons name="sparkles-outline" size={16} color={theme.colors.emerald} />
                  <Text style={[theme.typography.captionStrong, { color: theme.colors.emerald, flex: 1 }]}>
                    {formatPace(prLivePreview.avgPaceSecPerKm, unitSystem)} ·{' '}
                    {t('stats.vdotEstimate', { vdot: prLivePreview.vdot.toFixed(1) })}
                  </Text>
                </View>
              )}

              {/* Race Name */}
              <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                {locale === 'zh-CN' ? '赛事名称' : 'Race Name'}
              </Text>
              <TextInput
                value={raceNameInput}
                onChangeText={setRaceNameInput}
                placeholder={t('stats.raceNamePlaceholder')}
                placeholderTextColor={theme.colors.textMuted}
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderColor: theme.colors.borderStrong,
                    color: theme.colors.textPrimary,
                  },
                ]}
              />

              {/* Date */}
              <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                {locale === 'zh-CN' ? '比赛日期 (YYYY-MM-DD)' : 'Race Date (YYYY-MM-DD)'}
              </Text>
              <TextInput
                value={dateInput}
                onChangeText={setDateInput}
                placeholder="2026-10-18"
                placeholderTextColor={theme.colors.textMuted}
                style={[
                  styles.input,
                  theme.typography.mono,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderColor: theme.colors.borderStrong,
                    color: theme.colors.textPrimary,
                  },
                ]}
              />

              {prFormError && (
                <Text style={[theme.typography.caption, { color: theme.colors.danger }]}>
                  {prFormError}
                </Text>
              )}

              <View style={styles.modalFooterRow}>
                <Pressable
                  onPress={() => setPrModalVisible(false)}
                  style={[
                    styles.secondaryBtn,
                    { borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.surfaceMuted },
                  ]}
                >
                  <Text style={[theme.typography.bodyStrong, { color: theme.colors.textPrimary }]}>
                    {t('common.cancel')}
                  </Text>
                </Pressable>
                <Pressable
                  disabled={isSavingPr}
                  onPress={() => void handleSaveManualPr()}
                  style={[
                    styles.primaryBtn,
                    { flex: 1, backgroundColor: theme.colors.accent, opacity: isSavingPr ? 0.6 : 1 },
                  ]}
                >
                  <Text style={[theme.typography.bodyStrong, { color: '#FFFFFF' }]}>
                    {t('common.save')}
                  </Text>
                </Pressable>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Fitness Anchor Update Confirmation Modal */}
      <Modal
        visible={anchorPrompt !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setAnchorPrompt(null)}
      >
        <View style={[styles.modalBackdrop, { backgroundColor: theme.colors.overlay }]}>
          <View
            style={[
              styles.modalSheet,
              theme.shadows.elevated,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.accentBorder,
                borderRadius: theme.radius.xl,
                padding: 20,
                gap: 14,
              },
            ]}
          >
            <View style={styles.promptIconRow}>
              <View style={[styles.promptIconCircle, { backgroundColor: theme.colors.accentSoft }]}>
                <Ionicons name="trending-up" size={24} color={theme.colors.accentText} />
              </View>
              <Text style={[theme.typography.h2, { color: theme.colors.textPrimary, flex: 1 }]}>
                {t('stats.anchorPromptTitle')}
              </Text>
            </View>

            {anchorPrompt && (
              <Text style={[theme.typography.body, { color: theme.colors.textSecondary }]}>
                {t('stats.anchorPromptBody', {
                  category: anchorPrompt.category,
                  time: anchorPrompt.formattedTime,
                  newVdot: anchorPrompt.newVdot.toFixed(1),
                  oldVdot: anchorPrompt.oldVdot.toFixed(1),
                })}
              </Text>
            )}

            <View style={styles.modalFooterRow}>
              <Pressable
                onPress={() => setAnchorPrompt(null)}
                style={[
                  styles.secondaryBtn,
                  { borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.surfaceMuted },
                ]}
              >
                <Text style={[theme.typography.bodyStrong, { color: theme.colors.textPrimary }]}>
                  {t('stats.keepCurrent')}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => void handleConfirmAnchorUpdate()}
                style={[styles.primaryBtn, { flex: 1, backgroundColor: theme.colors.accent }]}
              >
                <Text style={[theme.typography.bodyStrong, { color: '#FFFFFF' }]}>
                  {t('stats.updateAnchor')}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 14,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  sectionTitleBlock: {
    flex: 1,
    gap: 2,
  },
  logPrBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9999,
    gap: 4,
  },
  prGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  prCard: {
    width: '48.4%',
    flexGrow: 1,
    minWidth: 148,
    borderWidth: 1,
    padding: 13,
    gap: 5,
  },
  prCardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 6,
  },
  catBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
    borderWidth: 1,
  },
  vdotBadge: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 9999,
  },
  prTime: {
    marginTop: 4,
    fontVariant: ['tabular-nums'],
  },
  sourceTag: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 9999,
    gap: 4,
    marginTop: 3,
  },
  emptyPrBody: {
    paddingVertical: 14,
    alignItems: 'center',
    gap: 4,
  },
  anchorCard: {
    borderWidth: 1,
    padding: 15,
    gap: 12,
  },
  anchorHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  anchorTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  anchorIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editAnchorBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9999,
    borderWidth: 1,
  },
  anchorMetricsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  anchorStatBox: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    padding: 11,
  },
  vdotStepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  stepMiniBtn: {
    width: 26,
    height: 26,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  anchorEditorBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  anchorInputRow: {
    flexDirection: 'row',
    gap: 10,
  },
  anchorInputCol: {
    flex: 1,
    gap: 5,
  },
  zonesPreviewRow: {
    flexDirection: 'row',
    gap: 6,
  },
  zoneChip: {
    flex: 1,
    borderRadius: 9,
    borderWidth: 1,
    paddingVertical: 6,
    paddingHorizontal: 4,
    alignItems: 'center',
    gap: 2,
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 18,
  },
  modalSheet: {
    borderWidth: 1,
    maxHeight: '86%',
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  modalBody: {
    paddingHorizontal: 18,
    paddingBottom: 20,
    gap: 10,
  },
  categoryPickerRow: {
    flexDirection: 'row',
    gap: 8,
  },
  catOption: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  previewBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 8,
  },
  modalFooterRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  primaryBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  promptIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  promptIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
