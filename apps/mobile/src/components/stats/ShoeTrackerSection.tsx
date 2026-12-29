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
import {
  distanceUnitLabel,
  formatDistance,
  kmToMeters,
  metersToKm,
  metersToMiles,
  milesToMeters,
  type ShoeRecord,
  type WorkoutType,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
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

export function ShoeTrackerSection(): React.ReactElement {
  const { shoes, unitSystem, locale, theme, t, saveShoe, retireShoe } = useApp();
  const { colors, surface, typography } = theme;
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
    setSelectedTypes(['easy', 'long']);
    setFormError(null);
    setAddModalVisible(true);
  };

  const openEditModal = (shoe: ShoeRecord) => {
    setEditingShoe(shoe);
    setNameInput(shoe.name);
    setBrandInput(shoe.brand ?? '');
    const initDisplay =
      unitSystem === 'imperial'
        ? metersToMiles(shoe.initialDistanceMeters).toFixed(1).replace(/\.0$/, '')
        : metersToKm(shoe.initialDistanceMeters).toFixed(1).replace(/\.0$/, '');
    const maxDisplay =
      unitSystem === 'imperial'
        ? metersToMiles(shoe.maxDistanceMeters).toFixed(0)
        : metersToKm(shoe.maxDistanceMeters).toFixed(0);
    setInitialDistInput(initDisplay);
    setMaxDistInput(maxDisplay);
    setSelectedTypes(shoe.defaultForTypes);
    setFormError(null);
    setAddModalVisible(true);
  };

  const toggleWorkoutType = (type: WorkoutType) => {
    setSelectedTypes((prev) =>
      prev.includes(type) ? prev.filter((item) => item !== type) : [...prev, type],
    );
  };

  const handleCreateShoe = async () => {
    const cleanName = nameInput.trim();
    if (!cleanName) {
      setFormError(locale === 'zh-CN' ? '请填写跑鞋型号' : 'Enter a shoe model name.');
      return;
    }

    const parsedInit = Number(initialDistInput || '0');
    const parsedMax = Number(maxDistInput || '0');
    if (!Number.isFinite(parsedInit) || parsedInit < 0) {
      setFormError(locale === 'zh-CN' ? '初始里程无效' : 'Initial mileage must be >= 0.');
      return;
    }
    if (!Number.isFinite(parsedMax) || parsedMax <= 0) {
      setFormError(locale === 'zh-CN' ? '退役提醒里程必须大于 0' : 'Alert limit must be > 0.');
      return;
    }

    const toMeters = (val: number) =>
      Math.round(unitSystem === 'imperial' ? milesToMeters(val) : kmToMeters(val));

    const savedShoe: ShoeRecord = {
      id: editingShoe ? editingShoe.id : `shoe-${Date.now()}`,
      name: cleanName,
      brand: brandInput.trim() || undefined,
      initialDistanceMeters: toMeters(parsedInit),
      loggedDistanceMeters: editingShoe ? editingShoe.loggedDistanceMeters : 0,
      maxDistanceMeters: toMeters(parsedMax),
      defaultForTypes: selectedTypes,
      isRetired: editingShoe ? editingShoe.isRetired : false,
      createdAt: editingShoe ? editingShoe.createdAt : new Date().toISOString(),
    };

    await saveShoe(savedShoe);
    setEditingShoe(null);
    setAddModalVisible(false);
  };

  const getWorkoutTypeLabel = (type: WorkoutType): string => {
    const key = `workoutType.${type}` as TranslationKey;
    return t(key);
  };

  const renderShoeRow = (shoe: ShoeRecord) => {
    const totalMeters = shoe.initialDistanceMeters + shoe.loggedDistanceMeters;
    const maxMeters = Math.max(1000, shoe.maxDistanceMeters);
    const ratio = totalMeters / maxMeters;
    const barPct = Math.min(100, Math.max(3, Math.round(ratio * 100)));
    const isOverLimit = ratio >= 1.0;
    const isNearLimit = ratio >= 0.8;
    const remainingMeters = maxMeters - totalMeters;
    const isExpanded = expandedShoeId === shoe.id;

    const usedDisplay =
      unitSystem === 'imperial'
        ? metersToMiles(totalMeters).toFixed(0)
        : metersToKm(totalMeters).toFixed(0);
    const maxDisplay =
      unitSystem === 'imperial'
        ? metersToMiles(maxMeters).toFixed(0)
        : metersToKm(maxMeters).toFixed(0);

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
          <Text
            numberOfLines={1}
            style={[styles.shoeName, { color: colors.textPrimary }]}
          >
            {shoe.name}
          </Text>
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
              {usedDisplay} / {maxDisplay} {unitLabel}
            </Text>
            <Pressable
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={locale === 'zh-CN' ? '编辑跑鞋' : 'Edit shoe'}
              onPress={(e) => {
                e.stopPropagation();
                openEditModal(shoe);
              }}
              style={({ pressed }) => ({
                width: 32,
                height: 32,
                borderRadius: 8,
                backgroundColor: colors.surfaceMuted,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.72 : 1,
              })}
            >
              <Ionicons name="create-outline" size={16} color={colors.textSecondary} />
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

        {isExpanded && (
          <View style={styles.expandedRow}>
            <Text
              numberOfLines={1}
              style={[styles.expandedMeta, { color: colors.textMuted }]}
            >
              {shoe.defaultForTypes.length > 0
                ? shoe.defaultForTypes.map(getWorkoutTypeLabel).join(' · ')
                : remainingMeters >= 0
                  ? locale === 'zh-CN'
                    ? `剩余 ${formatDistance(remainingMeters, unitSystem, 0)}`
                    : `${formatDistance(remainingMeters, unitSystem, 0)} left`
                  : locale === 'zh-CN'
                    ? `超出 ${formatDistance(Math.abs(remainingMeters), unitSystem, 0)}`
                    : `+${formatDistance(Math.abs(remainingMeters), unitSystem, 0)} over`}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Pressable
                hitSlop={6}
                onPress={() => openEditModal(shoe)}
              >
                <Text style={[styles.retireActionText, { color: colors.textSecondary }]}>
                  {locale === 'zh-CN' ? '编辑' : 'Edit'}
                </Text>
              </Pressable>
              <Pressable
                hitSlop={6}
                onPress={() => void retireShoe(shoe.id, !shoe.isRetired)}
              >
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

  return (
    <>
      {/* Single Minimalist Shoe Rotation Card */}
      <View style={[surface.cardStyle, styles.card]}>
        <View style={styles.headerRow}>
          <Text style={[styles.headerTitle, { color: colors.textSecondary }]}>
            {locale === 'zh-CN' ? '跑鞋里程' : 'SHOE ROTATION'}
          </Text>
          <Pressable
            onPress={openAddModal}
            hitSlop={8}
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <Text style={[styles.addActionText, { color: colors.accent }]}>
              {locale === 'zh-CN' ? '+ 添加' : '+ Add'}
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

      {/* Add Shoe Modal */}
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
                  ? locale === 'zh-CN'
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
                  locale === 'zh-CN'
                    ? '例如：飞影 PB / Endorphin Speed 4'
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

              <Text style={[typography.label, { color: colors.textMuted }]}>
                {t('stats.shoeBrand')} ({t('common.optional')})
              </Text>
              <TextInput
                value={brandInput}
                onChangeText={setBrandInput}
                placeholder={locale === 'zh-CN' ? '例如：特步 / Saucony' : 'e.g. Saucony'}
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
                    {locale === 'zh-CN' ? `已有里程 (${unitLabel})` : `Initial (${unitLabel})`}
                  </Text>
                  <TextInput
                    value={initialDistInput}
                    onChangeText={setInitialDistInput}
                    keyboardType="decimal-pad"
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

              <Text style={[typography.label, { color: colors.textMuted }]}>
                {locale === 'zh-CN' ? '默认适用课表类型' : 'Default Workout Types'}
              </Text>
              <View style={styles.typesChipGrid}>
                {ASSIGNABLE_WORKOUT_TYPES.map((wt) => {
                  const selected = selectedTypes.includes(wt);
                  return (
                    <Pressable
                      key={wt}
                      onPress={() => toggleWorkoutType(wt)}
                      style={[
                        styles.selectableChip,
                        {
                          backgroundColor: selected ? colors.accent : colors.surfaceMuted,
                          borderRadius: surface.pillRadius,
                        },
                      ]}
                    >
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
                    {t('common.save')}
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
    padding: 14,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    gap: 8,
  },
  headerTitle: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  addActionText: {
    fontSize: 11,
    fontWeight: '700',
  },
  rowsList: {
    gap: 10,
  },
  shoeRow: {
    gap: 5,
  },
  shoeTopLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  shoeName: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  shoeDist: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    height: 6,
    borderRadius: 9999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 9999,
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
    fontSize: 10,
  },
  retireActionText: {
    fontSize: 10,
    fontWeight: '700',
  },
  emptyText: {
    fontSize: 12,
  },
  retiredSection: {
    marginTop: 10,
    paddingTop: 8,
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
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  twoColRow: {
    flexDirection: 'row',
    gap: 10,
  },
  typesChipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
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
});
