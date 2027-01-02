import React, { useEffect, useMemo, useState } from 'react';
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
import { KeyboardSafeView } from '../common/KeyboardSafeView';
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
  toActivityDayKey,
  type DistanceCategory,
  type PersonalRecord,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import { formatIsoDateLocal, parseRaceTimeString } from './statsHelpers';
import { formatDigitsAsDuration, formatDigitsAsIsoDate, parseIsoDateInput } from '../../utils/digitTimeInput';
import { PrHistoryModal } from './PrHistoryModal';

const PR_CATEGORIES: readonly DistanceCategory[] = ['5K', '10K', 'HM', 'FM'];
const PR_ROWS: readonly [
  readonly [DistanceCategory, DistanceCategory],
  readonly [DistanceCategory, DistanceCategory],
] = [
  ['5K', '10K'],
  ['HM', 'FM'],
];
const PREVIEW_ZONES = ['E', 'M', 'T', 'I', 'R'] as const;

export interface PrWallSectionProps {
  onSelectActivity?: (activityId: string) => void;
  anchorEditorOpen?: boolean;
  onToggleAnchorEditor?: () => void;
}

interface AnchorUpdatePromptState {
  category: DistanceCategory;
  formattedTime: string;
  newVdot: number;
  oldVdot: number;
}

export function PrWallSection({
  onSelectActivity,
  anchorEditorOpen,
  onToggleAnchorEditor,
}: PrWallSectionProps): React.ReactElement {
  const {
    prs,
    profile,
    unitSystem,
    locale,
    theme,
    t,
    upsertPr,
    updateProfile,
  } = useCoreApp();

  const { colors, surface, typography } = theme;
  const isZine = theme.skinId === 'zine';
  const isHeritage = theme.skinId === 'heritage';
  const softAccentFg = isZine ? colors.textPrimary : colors.accent;
  const cellLineColor = isZine ? 'rgba(13, 13, 13, 0.16)' : colors.border;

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
  const [historyModalVisible, setHistoryModalVisible] = useState(false);
  const [historyCategory, setHistoryCategory] = useState<DistanceCategory>('5K');
  const [selectedCategory, setSelectedCategory] = useState<DistanceCategory>('10K');
  const [prSourceType, setPrSourceType] = useState<'manual_training' | 'manual_race'>('manual_training');
  const [timeInput, setTimeInput] = useState('');
  const [raceNameInput, setRaceNameInput] = useState('');
  const [dateInput, setDateInput] = useState(() => formatIsoDateLocal(new Date()));
  const [prFormError, setPrFormError] = useState<string | null>(null);
  const [isSavingPr, setIsSavingPr] = useState(false);

  // Fitness Anchor prompt after logging a faster PR
  const [anchorPrompt, setAnchorPrompt] = useState<AnchorUpdatePromptState | null>(null);

  // Inline Fitness Anchor Editor state (supports controlled prop from StatsScreen header)
  const [internalAnchorOpen, setInternalAnchorOpen] = useState(false);
  const isEditingAnchor =
    anchorEditorOpen !== undefined ? anchorEditorOpen : internalAnchorOpen;

  const toggleAnchorEditor = () => {
    if (onToggleAnchorEditor) {
      onToggleAnchorEditor();
    } else {
      setInternalAnchorOpen((prev) => !prev);
    }
  };

  const [vdotDraft, setVdotDraft] = useState(profile.fitnessVdot.toFixed(1));
  const [thresholdDraft, setThresholdDraft] = useState(() =>
    formatPace(
      profile.thresholdPaceSecPerKm ?? estimateThresholdPaceFromVdot(profile.fitnessVdot),
      unitSystem,
      false,
    ),
  );
  const [anchorEditError, setAnchorEditError] = useState<string | null>(null);

  // Keep draft inputs fresh whenever the inline editor opens or unit/profile changes
  useEffect(() => {
    if (isEditingAnchor) {
      const thresholdSec =
        profile.thresholdPaceSecPerKm ?? estimateThresholdPaceFromVdot(profile.fitnessVdot);
      setVdotDraft(profile.fitnessVdot.toFixed(1));
      setThresholdDraft(formatPace(thresholdSec, unitSystem, false));
      setAnchorEditError(null);
    }
  }, [isEditingAnchor, profile.fitnessVdot, profile.thresholdPaceSecPerKm, unitSystem]);

  const openPrModal = (category: DistanceCategory = '5K') => {
    setSelectedCategory(category);
    setPrSourceType('manual_training');
    setTimeInput('');
    setRaceNameInput('');
    setDateInput(formatIsoDateLocal(new Date()));
    setPrFormError(null);
    setPrModalVisible(true);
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
          ? '请输入有效用时数字（如输入 2230 自动变为 22:30，14200 自动变为 1:42:00）'
          : 'Enter valid time digits (e.g. 2230 -> 22:30, 14200 -> 1:42:00).',
      );
      return;
    }
    let cleanDate = formatIsoDateLocal(new Date());
    if (dateInput.trim().length > 0) {
      const parsedDate = parseIsoDateInput(dateInput);
      if (!parsedDate.isoDate) {
        setPrFormError(
          locale === 'zh-CN'
            ? '请输入有效日期数字（如 20261018 自动变为 2026-10-18）'
            : 'Enter valid date digits (e.g. 20261018 -> 2026-10-18).',
        );
        return;
      }
      cleanDate = parsedDate.isoDate;
    }

    setIsSavingPr(true);
    try {
      const existingBest = bestPrByCategory[selectedCategory];
      const isRace = prSourceType === 'manual_race';
      const [prYear, prMonth, prDay] = cleanDate.split('-').map(Number);
      const achievedAtIso = new Date(prYear!, prMonth! - 1, prDay!, 8, 0, 0).toISOString();
      const newPr: PersonalRecord = {
        id: `pr-${selectedCategory.toLowerCase()}-${isRace ? 'race' : 'self'}-${Date.now()}`,
        distanceCategory: selectedCategory,
        distanceMeters: prLivePreview.distanceMeters,
        durationSec: prLivePreview.durationSec,
        avgPaceSecPerKm: prLivePreview.avgPaceSecPerKm,
        estimatedVdot: prLivePreview.vdot,
        achievedAt: achievedAtIso,
        source: prSourceType,
        raceName:
          raceNameInput.trim() ||
          (locale === 'zh-CN'
            ? isRace
              ? `${selectedCategory} 正式赛事`
              : `${selectedCategory} 个人自测`
            : isRace
              ? `Official ${selectedCategory} Race`
              : `${selectedCategory} Self-Timed`),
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
    if (isEditingAnchor) {
      toggleAnchorEditor();
    }
  };

  const getShortSourceLabel = (source: PersonalRecord['source']): string => {
    if (source === 'manual_race') {
      return locale === 'zh-CN' ? '赛事' : 'Race';
    }
    if (source === 'manual_training') {
      return locale === 'zh-CN' ? '自测' : 'Self';
    }
    if (source === 'imported_gpx') {
      return locale === 'zh-CN' ? '导入' : 'Import';
    }
    return 'GPS';
  };

  const currentThresholdSec =
    profile.thresholdPaceSecPerKm ?? paceZones.thresholdPaceSecPerKm;
  const eMidSec = Math.round((paceZones.zones.E[0] + paceZones.zones.E[1]) / 2);
  const iMidSec = Math.round((paceZones.zones.I[0] + paceZones.zones.I[1]) / 2);

  const renderPrCell = (category: DistanceCategory) => {
    const pr = bestPrByCategory[category];
    const catColor = isHeritage ? colors.amber : colors.accent;

    return (
      <Pressable
        key={category}
        onPress={() => {
          if (pr) {
            setHistoryCategory(category);
            setHistoryModalVisible(true);
          } else {
            openPrModal(category);
          }
        }}
        style={({ pressed }) => [
          styles.prCell,
          {
            borderBottomColor: cellLineColor,
            opacity: pressed ? 0.72 : 1,
          },
        ]}
      >
        <View style={styles.prCellTop}>
          <Text style={[styles.prCategory, { color: catColor }]}>{category}</Text>
          <Text
            numberOfLines={1}
            style={[
              styles.prSource,
              { color: pr ? colors.textMuted : colors.accent },
            ]}
          >
            {pr
              ? (() => {
                  const dayKey = pr.achievedAt ? toActivityDayKey(pr.achievedAt) : '';
                  return `${getShortSourceLabel(pr.source)}${
                    dayKey.length >= 10 ? ` · ${dayKey.slice(2).replace(/-/g, '/')}` : ''
                  }`;
                })()
              : locale === 'zh-CN'
                ? '+ 录入'
                : '+ Log'}
          </Text>
        </View>

        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          style={[
            styles.prTime,
            {
              color: pr ? colors.textPrimary : colors.textMuted,
              fontFamily: surface.numericFontFamily,
              fontStyle: surface.numericFontStyle,
            },
          ]}
        >
          {pr ? formatDuration(pr.durationSec) : '—:—'}
        </Text>

        {pr ? (
          <Text
            numberOfLines={1}
            style={[styles.prPace, { color: colors.textSecondary }]}
          >
            {formatPace(pr.avgPaceSecPerKm, unitSystem)}
          </Text>
        ) : null}
      </Pressable>
    );
  };

  return (
    <>
      {/* Single Compact 2x2 Typographic PR Wall Card */}
      <View style={[surface.cardStyle, styles.card]}>
        {/* Card Header Row */}
        <View style={styles.cardHeader}>
          <Text style={[styles.cardHeaderLabel, { color: colors.textSecondary }]}>
            {locale === 'zh-CN' ? '个人 PR 墙' : 'PERSONAL RECORDS'}
          </Text>
        </View>

        {/* 2x2 Typographic Grid */}
        <View style={styles.grid}>
          {PR_ROWS.map(([leftCat, rightCat]) => (
            <View key={`${leftCat}-${rightCat}`} style={styles.gridRow}>
              {renderPrCell(leftCat)}
              {renderPrCell(rightCat)}
            </View>
          ))}
        </View>

        {/* Sleek 1-Line Fitness Anchor Toggle */}
        <Pressable
          onPress={toggleAnchorEditor}
          style={({ pressed }) => [
            styles.anchorToggleRow,
            { opacity: pressed ? 0.72 : 1 },
          ]}
        >
          <Text
            numberOfLines={1}
            style={[styles.anchorSummaryText, { color: colors.textSecondary }]}
          >
            {locale === 'zh-CN' ? '训练锚点 · ' : 'Anchor · '}
            T {formatPace(currentThresholdSec, unitSystem, false)} · E{' '}
            {formatPace(eMidSec, unitSystem, false)} · I{' '}
            {formatPace(iMidSec, unitSystem, false)}
          </Text>
          <Text style={[styles.anchorToggleAction, { color: colors.accent }]}>
            {isEditingAnchor
              ? locale === 'zh-CN'
                ? '收起'
                : 'Done'
              : locale === 'zh-CN'
                ? '调整 VDOT ›'
                : 'Edit Anchor ›'}
          </Text>
        </Pressable>

        {/* Collapsible Compact Fitness Anchor Inline Editor */}
        {isEditingAnchor && (
          <View style={[surface.subtleWellStyle, styles.anchorEditorBox]}>
            <View style={styles.stepperHeader}>
              <Text style={[styles.editorMicroLabel, { color: colors.textSecondary }]}>
                {locale === 'zh-CN' ? '当前训练跑力 (VDOT)' : 'ACTIVE FITNESS ANCHOR'}
              </Text>
              <View style={styles.vdotStepperRow}>
                <Pressable
                  onPress={() => void handleStepVdot(-0.5)}
                  style={({ pressed }) => [
                    styles.stepMiniBtn,
                    {
                      backgroundColor: colors.surface,
                      borderColor: cellLineColor,
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <Ionicons name="remove" size={13} color={colors.textPrimary} />
                </Pressable>
                <Text
                  style={[
                    styles.stepperValue,
                    {
                      color: colors.accent,
                      fontFamily: surface.numericFontFamily,
                    },
                  ]}
                >
                  {profile.fitnessVdot.toFixed(1)}
                </Text>
                <Pressable
                  onPress={() => void handleStepVdot(0.5)}
                  style={({ pressed }) => [
                    styles.stepMiniBtn,
                    {
                      backgroundColor: colors.surface,
                      borderColor: cellLineColor,
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <Ionicons name="add" size={13} color={colors.textPrimary} />
                </Pressable>
              </View>
            </View>

            <View style={styles.anchorInputRow}>
              <View style={styles.anchorInputCol}>
                <Text style={[styles.editorMicroLabel, { color: colors.textMuted }]}>
                  VDOT
                </Text>
                <TextInput
                  value={vdotDraft}
                  onChangeText={handleVdotInputChange}
                  keyboardType="decimal-pad"
                  placeholder="49.5"
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.compactInput,
                    typography.monoStrong,
                    {
                      backgroundColor: colors.surface,
                      borderColor: cellLineColor,
                      borderRadius: surface.buttonRadius,
                      color: colors.textPrimary,
                    },
                  ]}
                />
              </View>

              <View style={styles.anchorInputCol}>
                <Text style={[styles.editorMicroLabel, { color: colors.textMuted }]}>
                  {t('stats.thresholdPace')} ({unitSystem === 'imperial' ? 'min/mi' : 'min/km'})
                </Text>
                <TextInput
                  value={thresholdDraft}
                  onChangeText={handleThresholdInputChange}
                  placeholder={unitSystem === 'imperial' ? '6:50' : '4:15'}
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.compactInput,
                    typography.monoStrong,
                    {
                      backgroundColor: colors.surface,
                      borderColor: cellLineColor,
                      borderRadius: surface.buttonRadius,
                      color: colors.textPrimary,
                    },
                  ]}
                />
              </View>

              <Pressable
                onPress={() => void handleSaveAnchorEdits()}
                style={({ pressed }) => [
                  styles.compactSaveBtn,
                  {
                    backgroundColor: pressed ? colors.accentPressed : colors.accent,
                    borderRadius: surface.buttonRadius,
                  },
                ]}
              >
                <Text style={[styles.compactSaveText, { color: colors.accentText }]}>
                  {t('common.save')}
                </Text>
              </Pressable>
            </View>

            {anchorEditError && (
              <Text style={[typography.micro, { color: colors.danger }]}>
                {anchorEditError}
              </Text>
            )}

            {/* Compact 5-Zone Readout */}
            <View
              style={[
                styles.zonesRow,
                { borderTopColor: cellLineColor },
              ]}
            >
              {PREVIEW_ZONES.map((zone) => {
                const zToken = colors.paceZones[zone];
                const range = paceZones.zones[zone];
                return (
                  <View key={zone} style={styles.zoneCol}>
                    <Text style={[styles.zoneCode, { color: zToken.fg }]}>{zone}</Text>
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      style={[styles.zonePace, { color: colors.textPrimary }]}
                    >
                      {formatPaceRange(range, unitSystem, false)}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>
        )}
      </View>

      {/* PR History & Progression Modal */}
      <PrHistoryModal
        visible={historyModalVisible}
        initialCategory={historyCategory}
        onClose={() => setHistoryModalVisible(false)}
        onOpenLogPr={(cat) => {
          setHistoryModalVisible(false);
          openPrModal(cat);
        }}
        onSelectActivity={onSelectActivity}
      />

      {/* Log Official Race PR Modal */}
      <Modal
        visible={prModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPrModalVisible(false)}
      >
        <KeyboardSafeView isModal style={[styles.modalBackdrop, { backgroundColor: colors.overlay }]}>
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

            <ScrollView
              contentContainerStyle={styles.modalBody}
              keyboardShouldPersistTaps="handled"
            >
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

              <Text style={[typography.label, { color: colors.textMuted }]}>
                {locale === 'zh-CN' ? '成绩类型' : 'Record Type'}
              </Text>
              <View style={[surface.subtleWellStyle, styles.categoryPickerRow]}>
                {(
                  [
                    {
                      id: 'manual_training' as const,
                      label: locale === 'zh-CN' ? '日常自测 / 训练' : 'Self-Timed / Training',
                    },
                    {
                      id: 'manual_race' as const,
                      label: locale === 'zh-CN' ? '正式赛事' : 'Official Race',
                    },
                  ] as const
                ).map((opt) => {
                  const active = prSourceType === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => setPrSourceType(opt.id)}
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
                          typography.captionStrong,
                          { color: active ? colors.accentText : colors.textPrimary },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[typography.label, { color: colors.textMuted }]}>
                {t('common.duration')}
              </Text>
              <TextInput
                value={timeInput}
                onChangeText={(txt) => {
                  setTimeInput(formatDigitsAsDuration(txt));
                  setPrFormError(null);
                }}
                keyboardType="number-pad"
                placeholder={
                  selectedCategory === '5K'
                    ? locale === 'zh-CN'
                      ? '输入 2230 → 22:30'
                      : 'e.g. 2230 -> 22:30'
                    : selectedCategory === '10K'
                      ? locale === 'zh-CN'
                        ? '输入 4630 → 46:30'
                        : 'e.g. 4630 -> 46:30'
                      : selectedCategory === 'HM'
                        ? locale === 'zh-CN'
                          ? '输入 14200 → 1:42:00'
                          : 'e.g. 14200 -> 1:42:00'
                        : locale === 'zh-CN'
                          ? '输入 33500 → 3:35:00'
                          : 'e.g. 33500 -> 3:35:00'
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

              <Text style={[typography.label, { color: colors.textMuted }]}>
                {locale === 'zh-CN' ? '备注 / 赛事名称（选填）' : 'Notes / Race Name (Optional)'}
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

              <Text style={[typography.label, { color: colors.textMuted }]}>
                {locale === 'zh-CN' ? '达成日期（选填，纯数字自动分隔）' : 'Date Achieved (Optional, digits only)'}
              </Text>
              <TextInput
                value={dateInput}
                onChangeText={(v) => {
                  setDateInput(formatDigitsAsIsoDate(v));
                  setPrFormError(null);
                }}
                keyboardType="number-pad"
                maxLength={10}
                placeholder="20261018"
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
        </KeyboardSafeView>
      </Modal>

      {/* Fitness Anchor Update Confirmation Modal */}
      <Modal
        visible={anchorPrompt !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setAnchorPrompt(null)}
      >
        <View style={[styles.modalBackdrop, { backgroundColor: colors.overlay }]}>
          <View style={[surface.cardStyle, styles.modalSheet, { padding: 20, gap: 14 }]}>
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
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 14,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    gap: 8,
  },
  cardHeaderLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  cardHeaderAction: {
    fontSize: 11,
    fontWeight: '700',
  },
  grid: {
    gap: 10,
  },
  gridRow: {
    flexDirection: 'row',
    gap: 16,
  },
  prCell: {
    flex: 1,
    paddingBottom: 8,
    borderBottomWidth: 1,
  },
  prCellTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  prCategory: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  prSource: {
    fontSize: 10,
    fontWeight: '500',
    flexShrink: 1,
  },
  prTime: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  prPace: {
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  anchorToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 10,
    paddingTop: 2,
  },
  anchorSummaryText: {
    flex: 1,
    fontSize: 11,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  anchorToggleAction: {
    fontSize: 11,
    fontWeight: '700',
  },
  anchorEditorBox: {
    marginTop: 10,
    padding: 10,
    gap: 9,
  },
  stepperHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  editorMicroLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  vdotStepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepMiniBtn: {
    width: 26,
    height: 26,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperValue: {
    fontSize: 15,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    minWidth: 36,
    textAlign: 'center',
  },
  anchorInputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  anchorInputCol: {
    flex: 1,
    gap: 4,
  },
  compactInput: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 9,
    paddingVertical: 7,
    fontSize: 13,
  },
  compactSaveBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  compactSaveText: {
    fontSize: 12,
    fontWeight: '700',
  },
  zonesRow: {
    flexDirection: 'row',
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  zoneCol: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  zoneCode: {
    fontSize: 10,
    fontWeight: '800',
  },
  zonePace: {
    fontSize: 10,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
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
