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
const PR_ROWS: readonly [readonly [DistanceCategory, DistanceCategory], readonly [DistanceCategory, DistanceCategory]] = [
  ['5K', '10K'],
  ['HM', 'FM'],
];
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

  const { colors, surface, typography } = theme;
  const isZine = theme.skinId === 'zine';
  const softAccentFg = isZine ? colors.textPrimary : colors.accent;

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

      // Prompt user to update Fitness Anchor if new PR VDOT exceeds current anchor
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
        color: colors.emerald,
      };
    }
    if (source === 'imported_gpx') {
      return {
        label: t('stats.importedGpx'),
        color: colors.sky,
      };
    }
    return {
      label: t('stats.gpsAuto'),
      color: colors.amber,
    };
  };

  const currentThresholdSec =
    profile.thresholdPaceSecPerKm ?? paceZones.thresholdPaceSecPerKm;

  const renderLedgerCell = (category: DistanceCategory) => {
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
          styles.ledgerCell,
          { opacity: pressed ? 0.72 : 1 },
        ]}
      >
        <View style={styles.ledgerCellTop}>
          <Text
            style={[
              typography.label,
              {
                color: pr ? colors.accent : colors.textMuted,
                fontFamily: surface.displayFontFamily,
              },
            ]}
          >
            {category}
          </Text>
          {pr && (
            <Text style={[typography.micro, styles.tabularText, { color: colors.textMuted }]}>
              VDOT {pr.estimatedVdot.toFixed(1)}
            </Text>
          )}
        </View>

        {pr && sourceMeta ? (
          <>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[
                typography.hudSubMetric,
                styles.ledgerTime,
                { color: colors.textPrimary },
              ]}
            >
              {formatDuration(pr.durationSec)}
            </Text>

            <Text style={[typography.mono, { color: colors.textSecondary }]}>
              {formatPace(pr.avgPaceSecPerKm, unitSystem)}
            </Text>

            <View style={styles.ledgerMetaLine}>
              <View style={[styles.sourceDot, { backgroundColor: sourceMeta.color }]} />
              <Text
                numberOfLines={1}
                style={[typography.micro, { color: colors.textSecondary, flexShrink: 1 }]}
              >
                {sourceMeta.label}
              </Text>
            </View>

            <Text
              numberOfLines={1}
              style={[typography.micro, { color: colors.textMuted }]}
            >
              {pr.raceName ? `${pr.raceName} · ` : ''}
              {formatShortDate(pr.achievedAt, locale)}
            </Text>
          </>
        ) : (
          <View style={styles.emptyCellBody}>
            <Text style={[typography.hudSubMetric, { color: colors.textMuted }]}>
              —:—
            </Text>
            <View style={styles.emptyCellAction}>
              <Ionicons name="add-circle-outline" size={13} color={colors.accent} />
              <Text style={[typography.captionStrong, { color: colors.accent }]}>
                {locale === 'zh-CN' ? `录入 ${category}` : `Log ${category}`}
              </Text>
            </View>
            <Text style={[typography.micro, { color: colors.textMuted }]}>
              {locale === 'zh-CN' ? '添加官方净成绩' : 'Add chip time'}
            </Text>
          </View>
        )}
      </Pressable>
    );
  };

  return (
    <View style={styles.container}>
      {/* Section Header */}
      <View style={styles.sectionHeader}>
        <View style={styles.sectionTitleBlock}>
          <Text style={[typography.h2, { color: colors.textPrimary }]}>
            {t('stats.allTimeBests')}
          </Text>
          <Text style={[typography.caption, { color: colors.textSecondary }]}>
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
              backgroundColor: pressed ? colors.accentPressed : colors.accent,
              borderRadius: surface.pillRadius,
            },
          ]}
        >
          <Ionicons name="add" size={15} color={colors.accentText} />
          <Text style={[typography.captionStrong, { color: colors.accentText }]}>
            {t('stats.addManualPr')}
          </Text>
        </Pressable>
      </View>

      {/* Single Crisp 2x2 Typographic PR Ledger Card */}
      <View style={[surface.cardStyle, styles.ledgerCard]}>
        {PR_ROWS.map(([leftCat, rightCat], rowIdx) => (
          <View
            key={`${leftCat}-${rightCat}`}
            style={[
              styles.ledgerRow,
              rowIdx === 0 && {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: colors.border,
              },
            ]}
          >
            {renderLedgerCell(leftCat)}
            <View
              style={[
                styles.ledgerVerticalRule,
                { backgroundColor: colors.border },
              ]}
            />
            {renderLedgerCell(rightCat)}
          </View>
        ))}
      </View>

      {/* Active Fitness Anchor Card */}
      <View style={[surface.cardStyle, styles.anchorCard]}>
        <View style={styles.anchorHeader}>
          <View style={styles.anchorTitleBlock}>
            <Text style={[typography.h3, { color: colors.textPrimary }]}>
              {t('stats.fitnessAnchor')}
            </Text>
            <Text style={[typography.caption, { color: colors.textSecondary }]}>
              {t('stats.fitnessAnchorDesc')}
            </Text>
          </View>

          <Pressable
            onPress={() => (isEditingAnchor ? setIsEditingAnchor(false) : openAnchorEditor())}
            style={({ pressed }) => [
              surface.subtleWellStyle,
              styles.editAnchorBtn,
              {
                borderRadius: surface.pillRadius,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            <Ionicons
              name={isEditingAnchor ? 'close' : 'create-outline'}
              size={13}
              color={colors.textPrimary}
            />
            <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
              {isEditingAnchor ? t('common.cancel') : t('common.edit')}
            </Text>
          </Pressable>
        </View>

        {/* Clean 2-Column Typographic Anchor Strip */}
        <View
          style={[
            styles.anchorStrip,
            {
              borderTopColor: colors.border,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <View style={styles.anchorCol}>
            <Text style={[typography.label, { color: colors.textMuted }]}>
              {t('stats.currentVdot')}
            </Text>
            <View style={styles.vdotStepperRow}>
              <Pressable
                onPress={() => void handleStepVdot(-0.5)}
                style={({ pressed }) => [
                  surface.subtleWellStyle,
                  styles.stepMiniBtn,
                  {
                    borderRadius: surface.buttonRadius,
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}
              >
                <Ionicons name="remove" size={14} color={colors.textPrimary} />
              </Pressable>
              <Text
                style={[
                  typography.hudSubMetric,
                  styles.anchorHeroValue,
                  { color: colors.accent },
                ]}
              >
                {profile.fitnessVdot.toFixed(1)}
              </Text>
              <Pressable
                onPress={() => void handleStepVdot(0.5)}
                style={({ pressed }) => [
                  surface.subtleWellStyle,
                  styles.stepMiniBtn,
                  {
                    borderRadius: surface.buttonRadius,
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}
              >
                <Ionicons name="add" size={14} color={colors.textPrimary} />
              </Pressable>
            </View>
          </View>

          <View style={[styles.anchorVerticalRule, { backgroundColor: colors.border }]} />

          <View style={styles.anchorCol}>
            <Text style={[typography.label, { color: colors.textMuted }]}>
              {t('stats.thresholdPace')}
            </Text>
            <Text
              style={[
                typography.hudSubMetric,
                styles.anchorHeroValue,
                { color: colors.textPrimary, marginTop: 4 },
              ]}
            >
              {formatPace(currentThresholdSec, unitSystem)}
            </Text>
          </View>
        </View>

        {/* Inline Direct Edit Controls */}
        {isEditingAnchor && (
          <View style={[surface.subtleWellStyle, styles.anchorEditorBox]}>
            <View style={styles.anchorInputRow}>
              <View style={styles.anchorInputCol}>
                <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
                  VDOT
                </Text>
                <TextInput
                  value={vdotDraft}
                  onChangeText={handleVdotInputChange}
                  keyboardType="decimal-pad"
                  placeholder="49.5"
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.input,
                    typography.monoStrong,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.border,
                      borderRadius: surface.buttonRadius,
                      color: colors.textPrimary,
                    },
                  ]}
                />
              </View>
              <View style={styles.anchorInputCol}>
                <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
                  {t('stats.thresholdPace')} ({unitSystem === 'imperial' ? 'min/mi' : 'min/km'})
                </Text>
                <TextInput
                  value={thresholdDraft}
                  onChangeText={handleThresholdInputChange}
                  placeholder={unitSystem === 'imperial' ? '6:50' : '4:15'}
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.input,
                    typography.monoStrong,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.border,
                      borderRadius: surface.buttonRadius,
                      color: colors.textPrimary,
                    },
                  ]}
                />
              </View>
            </View>

            {anchorEditError && (
              <Text style={[typography.caption, { color: colors.danger }]}>
                {anchorEditError}
              </Text>
            )}

            <Pressable
              onPress={() => void handleSaveAnchorEdits()}
              style={({ pressed }) => [
                styles.primaryBtn,
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.accent,
                  borderRadius: surface.buttonRadius,
                },
              ]}
            >
              <Text style={[typography.bodyStrong, { color: colors.accentText }]}>
                {t('common.save')}
              </Text>
            </Pressable>
          </View>
        )}

        {/* Recessed 5-Column E / M / T / I / R Pace Zone Strip (Zero Nested Borders) */}
        <View style={[surface.subtleWellStyle, styles.zonesStrip]}>
          {PREVIEW_ZONES.map((zone, idx) => {
            const zToken = colors.paceZones[zone];
            const range = paceZones.zones[zone];
            return (
              <View
                key={zone}
                style={[
                  styles.zoneCol,
                  idx > 0 && {
                    borderLeftWidth: StyleSheet.hairlineWidth,
                    borderLeftColor: colors.border,
                  },
                ]}
              >
                <View style={[styles.zoneAccentBar, { backgroundColor: zToken.solid }]} />
                <Text style={[typography.captionStrong, { color: zToken.fg }]}>{zone}</Text>
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={[
                    typography.micro,
                    styles.tabularText,
                    { color: colors.textPrimary },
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
        <View style={[styles.modalBackdrop, { backgroundColor: colors.overlay }]}>
          <View style={[surface.cardStyle, styles.modalSheet]}>
            <View
              style={[
                styles.modalHeader,
                {
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              <Text style={[typography.h2, { color: colors.textPrimary }]}>
                {t('stats.addManualPr')}
              </Text>
              <Pressable onPress={() => setPrModalVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
              {/* Category Selector */}
              <Text style={[typography.label, { color: colors.textMuted }]}>
                {t('common.distance')}
              </Text>
              <View style={[surface.subtleWellStyle, styles.categoryPickerRow]}>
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
                          backgroundColor: active ? colors.accent : 'transparent',
                          borderRadius: surface.buttonRadius,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.bodyStrong,
                          { color: active ? colors.accentText : colors.textPrimary },
                        ]}
                      >
                        {cat}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {/* Chip Time */}
              <Text style={[typography.label, { color: colors.textMuted }]}>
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
                placeholderTextColor={colors.textMuted}
                style={[
                  surface.subtleWellStyle,
                  styles.input,
                  typography.monoStrong,
                  {
                    borderColor: colors.border,
                    borderRadius: surface.buttonRadius,
                    color: colors.textPrimary,
                  },
                ]}
              />

              {/* Live VDOT & Pace Preview */}
              {prLivePreview && (
                <View
                  style={[
                    styles.previewBanner,
                    {
                      backgroundColor: colors.emeraldSoft,
                      borderRadius: surface.buttonRadius,
                    },
                  ]}
                >
                  <Ionicons name="sparkles-outline" size={16} color={colors.emerald} />
                  <Text style={[typography.captionStrong, { color: colors.emerald, flex: 1 }]}>
                    {formatPace(prLivePreview.avgPaceSecPerKm, unitSystem)} ·{' '}
                    {t('stats.vdotEstimate', { vdot: prLivePreview.vdot.toFixed(1) })}
                  </Text>
                </View>
              )}

              {/* Race Name */}
              <Text style={[typography.label, { color: colors.textMuted }]}>
                {locale === 'zh-CN' ? '赛事名称' : 'Race Name'}
              </Text>
              <TextInput
                value={raceNameInput}
                onChangeText={setRaceNameInput}
                placeholder={t('stats.raceNamePlaceholder')}
                placeholderTextColor={colors.textMuted}
                style={[
                  surface.subtleWellStyle,
                  styles.input,
                  {
                    borderColor: colors.border,
                    borderRadius: surface.buttonRadius,
                    color: colors.textPrimary,
                  },
                ]}
              />

              {/* Date */}
              <Text style={[typography.label, { color: colors.textMuted }]}>
                {locale === 'zh-CN' ? '比赛日期 (YYYY-MM-DD)' : 'Race Date (YYYY-MM-DD)'}
              </Text>
              <TextInput
                value={dateInput}
                onChangeText={setDateInput}
                placeholder="2026-10-18"
                placeholderTextColor={colors.textMuted}
                style={[
                  surface.subtleWellStyle,
                  styles.input,
                  typography.mono,
                  {
                    borderColor: colors.border,
                    borderRadius: surface.buttonRadius,
                    color: colors.textPrimary,
                  },
                ]}
              />

              {prFormError && (
                <Text style={[typography.caption, { color: colors.danger }]}>
                  {prFormError}
                </Text>
              )}

              <View style={styles.modalFooterRow}>
                <Pressable
                  onPress={() => setPrModalVisible(false)}
                  style={[
                    surface.subtleWellStyle,
                    styles.secondaryBtn,
                    { borderRadius: surface.buttonRadius },
                  ]}
                >
                  <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                    {t('common.cancel')}
                  </Text>
                </Pressable>
                <Pressable
                  disabled={isSavingPr}
                  onPress={() => void handleSaveManualPr()}
                  style={[
                    styles.primaryBtn,
                    {
                      flex: 1,
                      backgroundColor: colors.accent,
                      borderRadius: surface.buttonRadius,
                      opacity: isSavingPr ? 0.6 : 1,
                    },
                  ]}
                >
                  <Text style={[typography.bodyStrong, { color: colors.accentText }]}>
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
        <View style={[styles.modalBackdrop, { backgroundColor: colors.overlay }]}>
          <View
            style={[
              surface.cardStyle,
              styles.modalSheet,
              { padding: 20, gap: 14 },
            ]}
          >
            <View style={styles.promptIconRow}>
              <View
                style={[
                  styles.promptIconCircle,
                  {
                    backgroundColor: colors.accentSoft,
                    borderRadius: surface.buttonRadius,
                  },
                ]}
              >
                <Ionicons name="trending-up" size={22} color={softAccentFg} />
              </View>
              <Text style={[typography.h2, { color: colors.textPrimary, flex: 1 }]}>
                {t('stats.anchorPromptTitle')}
              </Text>
            </View>

            {anchorPrompt && (
              <Text style={[typography.body, { color: colors.textSecondary }]}>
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
                  surface.subtleWellStyle,
                  styles.secondaryBtn,
                  { borderRadius: surface.buttonRadius },
                ]}
              >
                <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                  {t('stats.keepCurrent')}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => void handleConfirmAnchorUpdate()}
                style={[
                  styles.primaryBtn,
                  {
                    flex: 1,
                    backgroundColor: colors.accent,
                    borderRadius: surface.buttonRadius,
                  },
                ]}
              >
                <Text style={[typography.bodyStrong, { color: colors.accentText }]}>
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
    gap: 12,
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
    paddingVertical: 7,
    gap: 4,
  },
  ledgerCard: {
    overflow: 'hidden',
  },
  ledgerRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  ledgerCell: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 4,
  },
  ledgerVerticalRule: {
    width: StyleSheet.hairlineWidth,
    marginVertical: 12,
  },
  ledgerCellTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 6,
  },
  ledgerTime: {
    fontSize: 22,
    lineHeight: 27,
    marginTop: 2,
  },
  ledgerMetaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 3,
  },
  sourceDot: {
    width: 6,
    height: 6,
    borderRadius: 9999,
  },
  emptyCellBody: {
    paddingVertical: 6,
    gap: 4,
  },
  emptyCellAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  tabularText: {
    fontVariant: ['tabular-nums'],
  },
  anchorCard: {
    padding: 16,
    gap: 14,
  },
  anchorHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  anchorTitleBlock: {
    flex: 1,
    gap: 2,
  },
  editAnchorBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  anchorStrip: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 12,
  },
  anchorCol: {
    flex: 1,
    gap: 4,
  },
  anchorVerticalRule: {
    width: StyleSheet.hairlineWidth,
    marginHorizontal: 14,
  },
  anchorHeroValue: {
    fontSize: 22,
    lineHeight: 27,
  },
  vdotStepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
    gap: 8,
  },
  stepMiniBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  anchorEditorBox: {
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
  zonesStrip: {
    flexDirection: 'row',
    paddingVertical: 10,
    paddingHorizontal: 4,
  },
  zoneCol: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 3,
    gap: 3,
  },
  zoneAccentBar: {
    width: 18,
    height: 3,
    borderRadius: 9999,
    marginBottom: 1,
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 18,
  },
  modalSheet: {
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
    paddingTop: 14,
    paddingBottom: 20,
    gap: 10,
  },
  categoryPickerRow: {
    flexDirection: 'row',
    padding: 3,
    gap: 4,
  },
  catOption: {
    flex: 1,
    paddingVertical: 9,
    alignItems: 'center',
  },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  previewBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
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
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  promptIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  promptIconCircle: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
