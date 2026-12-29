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
  const softAccentFg = isZine ? colors.textPrimary : colors.accent;

  const [showRetired, setShowRetired] = useState(false);
  const [addModalVisible, setAddModalVisible] = useState(false);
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
    setNameInput('');
    setBrandInput('');
    setInitialDistInput('0');
    setMaxDistInput(unitSystem === 'imperial' ? '375' : '600');
    setSelectedTypes(['easy', 'long']);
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

    const newShoe: ShoeRecord = {
      id: `shoe-${Date.now()}`,
      name: cleanName,
      brand: brandInput.trim() || undefined,
      initialDistanceMeters: toMeters(parsedInit),
      loggedDistanceMeters: 0,
      maxDistanceMeters: toMeters(parsedMax),
      defaultForTypes: selectedTypes,
      isRetired: false,
      createdAt: new Date().toISOString(),
    };

    await saveShoe(newShoe);
    setAddModalVisible(false);
  };

  const getWorkoutTypeLabel = (type: WorkoutType): string => {
    const key = `workoutType.${type}` as TranslationKey;
    return t(key);
  };

  const renderShoeRow = (shoe: ShoeRecord, index: number, total: number) => {
    const totalMeters = shoe.initialDistanceMeters + shoe.loggedDistanceMeters;
    const maxMeters = Math.max(1000, shoe.maxDistanceMeters);
    const ratio = totalMeters / maxMeters;
    const pct = Math.round(ratio * 100);
    const barPct = Math.min(100, Math.max(2, pct));
    const isNearLimit = ratio >= 0.85;
    const remainingMeters = maxMeters - totalMeters;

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
      : ratio >= 0.85
        ? colors.danger
        : ratio >= 0.7
          ? colors.amber
          : colors.emerald;

    const isLast = index === total - 1;

    return (
      <View
        key={shoe.id}
        style={[
          styles.shoeRow,
          !isLast && {
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: colors.border,
          },
          { opacity: shoe.isRetired ? 0.72 : 1 },
        ]}
      >
        {/* Top Row: Name + Brand + Retire Action */}
        <View style={styles.shoeTopRow}>
          <View style={styles.shoeNameCol}>
            <View style={styles.shoeTitleRow}>
              <Text style={[typography.h3, { color: colors.textPrimary }]}>
                {shoe.name}
              </Text>
              {shoe.brand && (
                <Text style={[typography.caption, { color: colors.textMuted }]}>
                  · {shoe.brand}
                </Text>
              )}
            </View>
          </View>

          <Pressable
            onPress={() => void retireShoe(shoe.id, !shoe.isRetired)}
            style={({ pressed }) => [
              surface.subtleWellStyle,
              styles.retireBtn,
              {
                borderRadius: surface.pillRadius,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Ionicons
              name={shoe.isRetired ? 'refresh-outline' : 'archive-outline'}
              size={12}
              color={colors.textSecondary}
            />
            <Text style={[typography.micro, { color: colors.textSecondary }]}>
              {shoe.isRetired ? t('stats.unretireShoe') : t('stats.retireShoe')}
            </Text>
          </Pressable>
        </View>

        {/* Typographic Mileage + Percentage + Remaining/Warning */}
        <View style={styles.shoeStatsLine}>
          <View style={styles.mileagePair}>
            <Text style={[typography.monoStrong, { color: colors.textPrimary }]}>
              {t('stats.shoeLoggedOf', {
                used: usedDisplay,
                max: maxDisplay,
                unit: unitLabel,
              })}
            </Text>
            <Text style={[typography.mono, { color: barColor }]}>
              {pct}%
            </Text>
          </View>

          {isNearLimit && !shoe.isRetired ? (
            <View style={styles.warningInline}>
              <Ionicons name="alert-circle" size={12} color={colors.danger} />
              <Text style={[typography.micro, { color: colors.danger }]}>
                {t('stats.shoeNearLimit')}
              </Text>
            </View>
          ) : (
            <Text style={[typography.caption, { color: colors.textMuted }]}>
              {remainingMeters >= 0
                ? locale === 'zh-CN'
                  ? `剩余 ${formatDistance(remainingMeters, unitSystem, 0)}`
                  : `${formatDistance(remainingMeters, unitSystem, 0)} left`
                : locale === 'zh-CN'
                  ? `超出 ${formatDistance(Math.abs(remainingMeters), unitSystem, 0)}`
                  : `+${formatDistance(Math.abs(remainingMeters), unitSystem, 0)} over`}
            </Text>
          )}
        </View>

        {/* Slim 6px Progress Bar */}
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

        {/* Quiet Default Workout Type Tags */}
        {shoe.defaultForTypes.length > 0 && (
          <View style={styles.tagsWrap}>
            {shoe.defaultForTypes.map((wt) => (
              <View
                key={`${shoe.id}-${wt}`}
                style={[
                  styles.typeTag,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderRadius: surface.pillRadius,
                  },
                ]}
              >
                <Text style={[typography.micro, { color: colors.textSecondary }]}>
                  {getWorkoutTypeLabel(wt)}
                </Text>
              </View>
            ))}
          </View>
        )}
      </View>
    );
  };

  return (
    <View style={styles.container}>
      {/* Section Header */}
      <View style={styles.sectionHeader}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[typography.h2, { color: colors.textPrimary }]}>
            {t('stats.shoesTitle')}
          </Text>
          <Text style={[typography.caption, { color: colors.textSecondary }]}>
            {locale === 'zh-CN'
              ? `${activeShoes.length} 双在役跑鞋 · 自动按课表类型匹配`
              : `${activeShoes.length} active · Auto-assigned by workout type`}
          </Text>
        </View>

        <Pressable
          onPress={openAddModal}
          style={({ pressed }) => [
            styles.addShoeBtn,
            {
              backgroundColor: colors.accentSoft,
              borderRadius: surface.pillRadius,
              opacity: pressed ? 0.78 : 1,
            },
          ]}
        >
          <Ionicons name="add" size={15} color={softAccentFg} />
          <Text style={[typography.captionStrong, { color: softAccentFg }]}>
            {t('stats.addShoe')}
          </Text>
        </Pressable>
      </View>

      {/* Single Cohesive Card for Active Shoes */}
      {activeShoes.length === 0 ? (
        <View style={[surface.cardStyle, styles.emptyBox]}>
          <Text style={[typography.body, { color: colors.textSecondary }]}>
            {t('common.noData')}
          </Text>
        </View>
      ) : (
        <View style={[surface.cardStyle, styles.ledgerCard]}>
          {activeShoes.map((shoe, idx) => renderShoeRow(shoe, idx, activeShoes.length))}
        </View>
      )}

      {/* Collapsible Retired Shoes Ledger */}
      {retiredShoes.length > 0 && (
        <View style={styles.retiredWrap}>
          <Pressable
            onPress={() => setShowRetired((prev) => !prev)}
            style={styles.retiredToggleRow}
          >
            <Ionicons
              name={showRetired ? 'chevron-down' : 'chevron-forward'}
              size={15}
              color={colors.textMuted}
            />
            <Text style={[typography.captionStrong, { color: colors.textMuted }]}>
              {t('common.retired')} ({retiredShoes.length})
            </Text>
          </Pressable>
          {showRetired && (
            <View style={[surface.cardStyle, styles.ledgerCard]}>
              {retiredShoes.map((shoe, idx) => renderShoeRow(shoe, idx, retiredShoes.length))}
            </View>
          )}
        </View>
      )}

      {/* Add Shoe Modal */}
      <Modal
        visible={addModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setAddModalVisible(false)}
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
                {t('stats.addShoe')}
              </Text>
              <Pressable onPress={() => setAddModalVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
              <Text style={[typography.label, { color: colors.textMuted }]}>
                {t('stats.shoeName')}
              </Text>
              <TextInput
                value={nameInput}
                onChangeText={(v) => {
                  setNameInput(v);
                  setFormError(null);
                }}
                placeholder="e.g. Saucony Endorphin Speed 4"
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
                placeholder="e.g. Saucony"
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
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 10,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  addShoeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 11,
    paddingVertical: 7,
    gap: 4,
  },
  emptyBox: {
    padding: 18,
    alignItems: 'center',
  },
  ledgerCard: {
    overflow: 'hidden',
  },
  shoeRow: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 8,
  },
  shoeTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  shoeNameCol: {
    flex: 1,
  },
  shoeTitleRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: 6,
  },
  retireBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 9,
    paddingVertical: 5,
    gap: 4,
  },
  shoeStatsLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  mileagePair: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  warningInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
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
  tagsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  typeTag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  retiredWrap: {
    gap: 8,
  },
  retiredToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 4,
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
