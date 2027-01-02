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
import { KeyboardSafeView } from '../common/KeyboardSafeView';
import { ToggleSwitch } from '../common/ToggleSwitch';
import {
  computeShoeMileageStats,
  distanceUnitLabel,
  formatDistance,
  kmToMeters,
  lockShoeMileageCheckpoint,
  metersToKm,
  metersToMiles,
  milesToMeters,
  type ShoeRecord,
  type WorkoutType,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import { formatDigitsAsIsoDate, parseIsoDateInput } from '../../utils/digitTimeInput';
import type { TranslationKey } from '../../i18n';

const ASSIGNABLE_WORKOUT_TYPES: readonly WorkoutType[] = [
  'easy',
  'recovery',
  'long',
  'tempo',
  'threshold',
  'interval',
  'race',
];

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function ShoeTrackerSection(): React.ReactElement {
  const { shoes, activities, unitSystem, locale, theme, t, saveShoe, retireShoe } = useCoreApp();
  const { colors, surface, typography } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = theme.skinId === 'zine';
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.16)' : colors.border;

  const [expandedShoeId, setExpandedShoeId] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const [addModalVisible, setAddModalVisible] = useState(false);
  const [editingShoe, setEditingShoe] = useState<ShoeRecord | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [brandInput, setBrandInput] = useState('');
  const [initialDistInput, setInitialDistInput] = useState('0');
  const [maxDistInput, setMaxDistInput] = useState(unitSystem === 'imperial' ? '375' : '600');
  const [baselineRunsInput, setBaselineRunsInput] = useState('0');
  const [baselineDateInput, setBaselineDateInput] = useState(getTodayIso());
  const [lockOnSave, setLockOnSave] = useState(false);
  const [isUnlockedForEdit, setIsUnlockedForEdit] = useState(false);
  const [selectedTypes, setSelectedTypes] = useState<WorkoutType[]>(['easy', 'long']);
  const [formError, setFormError] = useState<string | null>(null);

  const activeShoes = useMemo(() => shoes.filter((s) => !s.isRetired), [shoes]);
  const retiredShoes = useMemo(() => shoes.filter((s) => s.isRetired), [shoes]);

  const unitLabel = distanceUnitLabel(unitSystem);

  const openAddModal = () => {
    setEditingShoe(null);
    setNameInput('');
    setBrandInput('');
    setInitialDistInput('0');
    setMaxDistInput(unitSystem === 'imperial' ? '375' : '600');
    setBaselineRunsInput('0');
    setBaselineDateInput(getTodayIso());
    setLockOnSave(false);
    setIsUnlockedForEdit(true);
    setSelectedTypes(['easy', 'long']);
    setFormError(null);
    setAddModalVisible(true);
  };

  const openEditModal = (shoe: ShoeRecord) => {
    const stats = computeShoeMileageStats(shoe, activities);
    setEditingShoe(shoe);
    setNameInput(shoe.name);
    setBrandInput(shoe.brand ?? '');
    const initDisplay =
      unitSystem === 'imperial'
        ? metersToMiles(shoe.initialDistanceMeters).toFixed(2)
        : metersToKm(shoe.initialDistanceMeters).toFixed(2);
    const maxDisplay =
      unitSystem === 'imperial'
        ? metersToMiles(shoe.maxDistanceMeters).toFixed(0)
        : metersToKm(shoe.maxDistanceMeters).toFixed(0);
    setInitialDistInput(initDisplay);
    setMaxDistInput(maxDisplay);
    setBaselineRunsInput(String(shoe.mileageBaselineRuns ?? stats.totalRuns));
    setBaselineDateInput(shoe.mileageBaselineDate ?? getTodayIso());
    setLockOnSave(Boolean(shoe.mileageLocked));
    setIsUnlockedForEdit(!shoe.mileageLocked);
    setSelectedTypes(shoe.defaultForTypes);
    setFormError(null);
    setAddModalVisible(true);
  };

  const handleUnlockForRecalibration = () => {
    if (!editingShoe) return;
    const stats = computeShoeMileageStats(editingShoe, activities);
    const totalDisplay =
      unitSystem === 'imperial'
        ? metersToMiles(stats.totalMeters).toFixed(2)
        : metersToKm(stats.totalMeters).toFixed(2);
    setInitialDistInput(totalDisplay);
    setBaselineRunsInput(String(stats.totalRuns));
    setBaselineDateInput(editingShoe.mileageBaselineDate ?? getTodayIso());
    setLockOnSave(true);
    setIsUnlockedForEdit(true);
    setFormError(null);
  };

  const toggleWorkoutType = (type: WorkoutType) => {
    setSelectedTypes((prev) =>
      prev.includes(type) ? prev.filter((item) => item !== type) : [...prev, type],
    );
  };

  const handleCreateShoe = async () => {
    const cleanName = nameInput.trim();
    if (!cleanName) {
      setFormError(isZh ? '请填写跑鞋型号' : 'Enter a shoe model name.');
      return;
    }

    const parsedInit = Number(initialDistInput || '0');
    const parsedMax = Number(maxDistInput || '0');
    const parsedRuns = Number(baselineRunsInput || '0');
    const cleanDate = baselineDateInput.trim();

    if (!Number.isFinite(parsedMax) || parsedMax <= 0) {
      setFormError(isZh ? '退役提醒里程必须大于 0' : 'Alert limit must be > 0.');
      return;
    }

    const keepLockedReadonly = Boolean(editingShoe?.mileageLocked && !isUnlockedForEdit);

    if (!keepLockedReadonly) {
      if (!Number.isFinite(parsedInit) || parsedInit < 0) {
        setFormError(isZh ? '当前累计里程无效' : 'Mileage must be >= 0.');
        return;
      }
      if (!Number.isFinite(parsedRuns) || parsedRuns < 0) {
        setFormError(isZh ? '累计次数必须 >= 0' : 'Run count must be >= 0.');
        return;
      }
      if (lockOnSave) {
        const parsedDate = parseIsoDateInput(cleanDate);
        if (!parsedDate.isoDate) {
          setFormError(
            isZh
              ? '请输入有效截止日期数字（如 20261229 自动变为 2026-12-29）'
              : 'Enter valid cutoff date digits (e.g. 20261229 -> 2026-12-29).',
          );
          return;
        }
      }
    }

    const toMeters = (val: number) =>
      Math.round(unitSystem === 'imperial' ? milesToMeters(val) : kmToMeters(val));
    const nowIso = new Date().toISOString();

    const baseShoe: ShoeRecord = {
      id: editingShoe ? editingShoe.id : `shoe-${Date.now()}`,
      name: cleanName,
      brand: brandInput.trim() || undefined,
      initialDistanceMeters: keepLockedReadonly
        ? editingShoe!.initialDistanceMeters
        : toMeters(parsedInit),
      loggedDistanceMeters: editingShoe ? editingShoe.loggedDistanceMeters : 0,
      maxDistanceMeters: toMeters(parsedMax),
      defaultForTypes: selectedTypes,
      isRetired: editingShoe ? editingShoe.isRetired : false,
      mileageBaselineDate: keepLockedReadonly
        ? editingShoe!.mileageBaselineDate
        : /^\d{4}-\d{2}-\d{2}$/.test(cleanDate)
          ? cleanDate
          : undefined,
      mileageBaselineRuns: keepLockedReadonly
        ? editingShoe!.mileageBaselineRuns
        : Math.max(0, Math.round(parsedRuns)),
      mileageLocked: keepLockedReadonly ? true : lockOnSave,
      updatedAt: nowIso,
      createdAt: editingShoe ? editingShoe.createdAt : nowIso,
    };

    const finalShoe =
      !keepLockedReadonly && lockOnSave
        ? lockShoeMileageCheckpoint(baseShoe, {
            totalDistanceMeters: toMeters(parsedInit),
            baselineDate: cleanDate,
            baselineRuns: Math.max(0, Math.round(parsedRuns)),
            nowIso,
          })
        : baseShoe;

    await saveShoe(finalShoe);
    setEditingShoe(null);
    setAddModalVisible(false);
  };

  const getWorkoutTypeLabel = (type: WorkoutType): string => {
    const key = `workoutType.${type}` as TranslationKey;
    return t(key);
  };

  const renderShoeRow = (shoe: ShoeRecord) => {
    const stats = computeShoeMileageStats(shoe, activities);
    const totalMeters = stats.totalMeters;
    const maxMeters = Math.max(1000, shoe.maxDistanceMeters);
    const ratio = totalMeters / maxMeters;
    const barPct = Math.min(100, Math.max(3, Math.round(ratio * 100)));
    const isOverLimit = ratio >= 1.0;
    const isNearLimit = ratio >= 0.8;
    const remainingMeters = stats.remainingMeters;
    const isExpanded = expandedShoeId === shoe.id;

    const usedDisplay =
      unitSystem === 'imperial'
        ? metersToMiles(totalMeters).toFixed(2)
        : metersToKm(totalMeters).toFixed(2);
    const maxDisplay =
      unitSystem === 'imperial'
        ? metersToMiles(maxMeters).toFixed(0)
        : metersToKm(maxMeters).toFixed(0);
    const runsLabel = isZh ? `${stats.totalRuns} 次` : `${stats.totalRuns} runs`;

    const barColor = shoe.isRetired
      ? colors.textMuted
      : isOverLimit
        ? colors.danger
        : isNearLimit
          ? colors.warning
          : colors.success;

    const distColor = shoe.isRetired
      ? colors.textMuted
      : isOverLimit
        ? colors.danger
        : isNearLimit
          ? colors.warning
          : colors.textSecondary;

    return (
      <Pressable
        key={shoe.id}
        onPress={() => setExpandedShoeId((prev) => (prev === shoe.id ? null : shoe.id))}
        style={({ pressed }) => [
          styles.shoeRow,
          { opacity: shoe.isRetired ? 0.65 : pressed ? 0.78 : 1 },
        ]}
      >
        <View style={styles.shoeTopLine}>
          <View style={styles.shoeTitleWrap}>
            <Text
              numberOfLines={1}
              style={[styles.shoeName, { color: colors.textPrimary }]}
            >
              {shoe.name}
            </Text>
            {stats.isLocked ? (
              <View
                style={[
                  styles.lockBadge,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderColor: hairlineColor,
                  },
                ]}
              >
                <Ionicons name="lock-closed" size={10} color={colors.textSecondary} />
                <Text style={[styles.lockBadgeText, { color: colors.textSecondary }]}>
                  {isZh ? '已锁定' : 'Locked'}
                </Text>
              </View>
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text
              style={[
                styles.shoeDist,
                {
                  color: distColor,
                  fontWeight: isNearLimit && !shoe.isRetired ? '700' : '500',
                },
              ]}
            >
              {usedDisplay} {unitLabel} / {maxDisplay} {unitLabel} · {runsLabel}
            </Text>
            <Pressable
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '编辑跑鞋' : 'Edit shoe'}
              onPress={(e) => {
                e.stopPropagation();
                openEditModal(shoe);
              }}
              style={({ pressed }) => ({
                width: 30,
                height: 30,
                borderRadius: 8,
                backgroundColor: colors.surfaceMuted,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.72 : 1,
              })}
            >
              <Ionicons name="create-outline" size={15} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>

        <View style={[styles.progressTrack, { backgroundColor: colors.surfaceMuted }]}>
          <View
            style={[
              styles.progressFill,
              {
                width: `${barPct}%`,
                backgroundColor: barColor,
              },
            ]}
          />
        </View>

        {stats.baselineDate ? (
          <Text numberOfLines={1} style={[styles.baselineSubLabel, { color: colors.textMuted }]}>
            {isZh
              ? `基准截至 ${stats.baselineDate} · 后续跑步自动累加`
              : `Baseline thru ${stats.baselineDate} · new runs auto-add`}
          </Text>
        ) : null}

        {isExpanded && (
          <View style={styles.expandedRow}>
            <Text
              numberOfLines={1}
              style={[styles.expandedMeta, { color: colors.textMuted }]}
            >
              {shoe.defaultForTypes.length > 0
                ? shoe.defaultForTypes.map(getWorkoutTypeLabel).join(' · ')
                : remainingMeters >= 0
                  ? isZh
                    ? `剩余 ${formatDistance(remainingMeters, unitSystem, 0)}`
                    : `${formatDistance(remainingMeters, unitSystem, 0)} left`
                  : isZh
                    ? `超出 ${formatDistance(Math.abs(remainingMeters), unitSystem, 0)}`
                    : `+${formatDistance(Math.abs(remainingMeters), unitSystem, 0)} over`}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Pressable hitSlop={6} onPress={() => openEditModal(shoe)}>
                <Text style={[styles.retireActionText, { color: colors.textSecondary }]}>
                  {isZh ? '编辑' : 'Edit'}
                </Text>
              </Pressable>
              <Pressable hitSlop={6} onPress={() => void retireShoe(shoe.id, !shoe.isRetired)}>
                <Text style={[styles.retireActionText, { color: colors.accent }]}>
                  {shoe.isRetired ? t('stats.unretireShoe') : t('stats.retireShoe')}
                </Text>
              </Pressable>
            </View>
          </View>
        )}
      </Pressable>
    );
  };

  const editingLockedStats = useMemo(() => {
    if (!editingShoe) return null;
    return computeShoeMileageStats(editingShoe, activities);
  }, [editingShoe, activities]);

  return (
    <>
      {/* Single Minimalist Shoe Rotation Card */}
      <View style={[surface.cardStyle, styles.card]}>
        <View style={styles.headerRow}>
          <Text style={[styles.headerTitle, { color: colors.textSecondary }]}>
            {isZh ? '跑鞋里程' : 'SHOE ROTATION'}
          </Text>
          <Pressable
            onPress={openAddModal}
            hitSlop={8}
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <Text style={[styles.addActionText, { color: colors.accent }]}>
              {isZh ? '+ 添加' : '+ Add'}
            </Text>
          </Pressable>
        </View>

        {activeShoes.length === 0 ? (
          <Text style={[styles.emptyText, { color: colors.textMuted }]}>
            {t('common.noData')}
          </Text>
        ) : (
          <View style={styles.rowsList}>{activeShoes.map(renderShoeRow)}</View>
        )}

        {retiredShoes.length > 0 && (
          <View style={[styles.retiredSection, { borderTopColor: hairlineColor }]}>
            <Pressable
              onPress={() => setShowRetired((prev) => !prev)}
              style={styles.retiredToggleRow}
            >
              <Text style={[styles.retiredToggleText, { color: colors.textMuted }]}>
                {t('common.retired')} ({retiredShoes.length}) {showRetired ? '▴' : '▾'}
              </Text>
            </Pressable>
            {showRetired && (
              <View style={[styles.rowsList, { marginTop: 8 }]}>
                {retiredShoes.map(renderShoeRow)}
              </View>
            )}
          </View>
        )}
      </View>

      {/* Add / Edit Shoe Modal */}
      <Modal
        visible={addModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setAddModalVisible(false)}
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
                {editingShoe
                  ? isZh
                    ? '编辑跑鞋'
                    : 'Edit Shoe'
                  : t('stats.addShoe')}
              </Text>
              <Pressable onPress={() => setAddModalVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.modalBody}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={[typography.label, { color: colors.textMuted }]}>
                {t('stats.shoeName')}
              </Text>
              <TextInput
                value={nameInput}
                onChangeText={(v) => {
                  setNameInput(v);
                  setFormError(null);
                }}
                placeholder={
                  isZh
                    ? '例如：特步 2000km 6.0 Pro'
                    : 'e.g. Saucony Endorphin Speed 4'
                }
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

              <View style={styles.twoColRow}>
                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {t('stats.shoeBrand')} ({t('common.optional')})
                  </Text>
                  <TextInput
                    value={brandInput}
                    onChangeText={setBrandInput}
                    placeholder={isZh ? '例如：特步' : 'e.g. Saucony'}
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
                </View>

                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {t('stats.shoeMaxKm', { unit: unitLabel })}
                  </Text>
                  <TextInput
                    value={maxDistInput}
                    onChangeText={setMaxDistInput}
                    keyboardType="decimal-pad"
                    placeholder={unitSystem === 'imperial' ? '375' : '600'}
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
                </View>
              </View>

              {/* Locked Mileage Baseline Calibration Section */}
              <View style={[styles.lockSection, { borderTopColor: hairlineColor }]}>
                <View style={styles.lockSectionHeader}>
                  <Ionicons name="lock-closed-outline" size={14} color={colors.textSecondary} />
                  <Text style={[styles.lockSectionTitle, { color: colors.textSecondary }]}>
                    {isZh ? '里程基准锁定' : 'LOCKED MILEAGE BASELINE'}
                  </Text>
                </View>

                {editingShoe?.mileageLocked && !isUnlockedForEdit && editingLockedStats ? (
                  <View style={styles.lockedReadonlyBox}>
                    <View style={styles.lockedStatsRow}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={[styles.lockedStatLabel, { color: colors.textMuted }]}>
                          {isZh ? '锁定总里程' : 'LOCKED TOTAL'}
                        </Text>
                        <Text
                          style={[
                            styles.lockedStatValue,
                            { color: colors.textPrimary },
                          ]}
                        >
                          {unitSystem === 'imperial'
                            ? `${metersToMiles(editingLockedStats.totalMeters).toFixed(2)} mi`
                            : `${metersToKm(editingLockedStats.totalMeters).toFixed(2)} km`}
                        </Text>
                      </View>
                      <View style={[styles.lockedStatDivider, { backgroundColor: hairlineColor }]} />
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={[styles.lockedStatLabel, { color: colors.textMuted }]}>
                          {isZh ? '累计次数' : 'TOTAL RUNS'}
                        </Text>
                        <Text style={[styles.lockedStatValue, { color: colors.textPrimary }]}>
                          {editingLockedStats.totalRuns} {isZh ? '次' : ''}
                        </Text>
                      </View>
                    </View>

                    <Text style={[styles.lockedMetaLine, { color: colors.textSecondary }]}>
                      {editingShoe.mileageBaselineDate
                        ? isZh
                          ? `基准截至 ${editingShoe.mileageBaselineDate} · 仅累加该日期之后的新跑步记录`
                          : `Cutoff ${editingShoe.mileageBaselineDate} · only runs after this date auto-add`
                        : isZh
                          ? '已锁定历史里程，防止误改与同步回滚'
                          : 'Historical mileage locked against accidental edits'}
                    </Text>

                    <Pressable
                      onPress={handleUnlockForRecalibration}
                      style={({ pressed }) => [
                        styles.unlockBtn,
                        {
                          backgroundColor: colors.surfaceMuted,
                          borderColor: hairlineColor,
                          borderRadius: surface.buttonRadius,
                          opacity: pressed ? 0.72 : 1,
                        },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={isZh ? '解锁并重新校准' : 'Unlock and recalibrate'}
                    >
                      <Ionicons name="lock-open-outline" size={15} color={colors.textPrimary} />
                      <Text style={[styles.unlockBtnText, { color: colors.textPrimary }]}>
                        {isZh ? '解锁并重新校准' : 'Unlock & Recalibrate'}
                      </Text>
                    </Pressable>
                  </View>
                ) : (
                  <View style={{ gap: 10 }}>
                    <View style={styles.twoColRow}>
                      <View style={{ flex: 1, gap: 6 }}>
                        <Text style={[typography.label, { color: colors.textMuted }]}>
                          {isZh
                            ? `当前累计里程 (${unitLabel})`
                            : `Current Total (${unitLabel})`}
                        </Text>
                        <TextInput
                          value={initialDistInput}
                          onChangeText={(v) => {
                            setInitialDistInput(v);
                            setFormError(null);
                          }}
                          keyboardType="decimal-pad"
                          placeholder="0.00"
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
                      </View>
                      <View style={{ flex: 1, gap: 6 }}>
                        <Text style={[typography.label, { color: colors.textMuted }]}>
                          {isZh ? '累计次数' : 'Total Runs'}
                        </Text>
                        <TextInput
                          value={baselineRunsInput}
                          onChangeText={(v) => {
                            setBaselineRunsInput(v.replace(/\D/g, ''));
                            setFormError(null);
                          }}
                          keyboardType="number-pad"
                          placeholder="0"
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
                      </View>
                    </View>

                    <View style={{ gap: 6 }}>
                      <Text style={[typography.label, { color: colors.textMuted }]}>
                        {isZh
                          ? '基准截止日期（纯数字自动分隔）'
                          : 'Baseline Cutoff Date (Digits only)'}
                      </Text>
                      <TextInput
                        value={baselineDateInput}
                        onChangeText={(v) => {
                          setBaselineDateInput(formatDigitsAsIsoDate(v));
                          setFormError(null);
                        }}
                        keyboardType="number-pad"
                        maxLength={10}
                        placeholder="20261229"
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
                    </View>

                    <View style={styles.lockToggleRow}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={[styles.lockToggleLabel, { color: colors.textPrimary }]}>
                          {isZh ? '锁定此里程基准' : 'Lock this mileage baseline'}
                        </Text>
                        <Text style={[styles.lockToggleHint, { color: colors.textMuted }]}>
                          {isZh
                            ? '保存后冻结截止日前的里程，后续跑步自动累加且防 AI 误覆盖'
                            : 'Freezes mileage thru cutoff date; future runs auto-add'}
                        </Text>
                      </View>
                      <ToggleSwitch
                        value={lockOnSave}
                        onValueChange={setLockOnSave}
                        accessibilityLabel={isZh ? '锁定此里程基准' : 'Lock mileage baseline'}
                      />
                    </View>
                  </View>
                )}
              </View>

              <Text style={[typography.label, { color: colors.textMuted }]}>
                {isZh ? '默认适用课表类型' : 'Default Workout Types'}
              </Text>
              <View style={styles.typesChipGrid}>
                {ASSIGNABLE_WORKOUT_TYPES.map((wt) => {
                  const selected = selectedTypes.includes(wt);
                  return (
                    <Pressable
                      key={wt}
                      onPress={() => toggleWorkoutType(wt)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      style={[
                        styles.selectableChip,
                        {
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          backgroundColor: selected ? colors.accent : colors.surfaceMuted,
                          borderRadius: 8,
                        },
                      ]}
                    >
                      {selected ? (
                        <Ionicons name="checkmark" size={13} color={colors.accentText} />
                      ) : null}
                      <Text
                        style={[
                          typography.captionStrong,
                          { color: selected ? colors.accentText : colors.textSecondary },
                        ]}
                      >
                        {getWorkoutTypeLabel(wt)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {formError && (
                <Text style={[typography.caption, { color: colors.danger }]}>
                  {formError}
                </Text>
              )}

              <View style={styles.modalFooterRow}>
                <Pressable
                  onPress={() => setAddModalVisible(false)}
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
                  onPress={() => void handleCreateShoe()}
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
                    {!editingShoe?.mileageLocked || isUnlockedForEdit
                      ? lockOnSave
                        ? isZh
                          ? '保存并锁定'
                          : 'Save & Lock'
                        : t('common.save')
                      : t('common.save')}
                  </Text>
                </Pressable>
              </View>
            </ScrollView>
          </View>
        </KeyboardSafeView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 16,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 8,
  },
  headerTitle: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  addActionText: {
    fontSize: 12,
    fontWeight: '700',
  },
  rowsList: {
    gap: 12,
  },
  shoeRow: {
    gap: 6,
  },
  shoeTopLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  shoeTitleWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  shoeName: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  lockBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  lockBadgeText: {
    fontSize: 10,
    lineHeight: 12,
    fontWeight: '600',
  },
  shoeDist: {
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  progressTrack: {
    height: 6,
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
  },
  baselineSubLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  expandedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 2,
  },
  expandedMeta: {
    flex: 1,
    fontSize: 11,
  },
  retireActionText: {
    fontSize: 11,
    fontWeight: '600',
  },
  emptyText: {
    fontSize: 12,
  },
  retiredSection: {
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  retiredToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  retiredToggleText: {
    fontSize: 11,
    fontWeight: '600',
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 16,
  },
  modalSheet: {
    maxHeight: '88%',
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
    gap: 12,
  },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    fontVariant: ['tabular-nums'],
  },
  twoColRow: {
    flexDirection: 'row',
    gap: 10,
  },
  lockSection: {
    marginTop: 4,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  lockSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  lockSectionTitle: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  lockedReadonlyBox: {
    gap: 10,
  },
  lockedStatsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 4,
  },
  lockedStatDivider: {
    width: StyleSheet.hairlineWidth,
    height: 30,
  },
  lockedStatLabel: {
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
  lockedStatValue: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  lockedMetaLine: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  unlockBtn: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  unlockBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  lockToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingTop: 4,
  },
  lockToggleLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  lockToggleHint: {
    fontSize: 11,
    lineHeight: 15,
  },
  typesChipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  selectableChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  modalFooterRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  primaryBtn: {
    height: 44,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtn: {
    height: 44,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
