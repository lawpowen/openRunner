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

  const renderShoeCard = (shoe: ShoeRecord) => {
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
      ? theme.colors.textMuted
      : ratio >= 0.85
        ? theme.colors.danger
        : ratio >= 0.7
          ? theme.colors.amber
          : theme.colors.emerald;

    return (
      <View
        key={shoe.id}
        style={[
          styles.shoeCard,
          theme.shadows.card,
          {
            backgroundColor: shoe.isRetired ? theme.colors.surfaceMuted : theme.colors.surface,
            borderColor:
              isNearLimit && !shoe.isRetired ? theme.colors.amber : theme.colors.border,
            borderRadius: theme.radius.md,
            opacity: shoe.isRetired ? 0.78 : 1,
          },
        ]}
      >
        <View style={styles.shoeTopRow}>
          <View style={styles.shoeNameCol}>
            <View style={styles.shoeTitleRow}>
              <Text style={[theme.typography.h3, { color: theme.colors.textPrimary }]}>
                {shoe.name}
              </Text>
              {shoe.brand && (
                <View
                  style={[
                    styles.brandPill,
                    { backgroundColor: theme.colors.surfaceElevated, borderColor: theme.colors.border },
                  ]}
                >
                  <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                    {shoe.brand}
                  </Text>
                </View>
              )}
            </View>
            <Text style={[theme.typography.mono, { color: theme.colors.textSecondary }]}>
              {t('stats.shoeLoggedOf', {
                used: usedDisplay,
                max: maxDisplay,
                unit: unitLabel,
              })}{' '}
              · {pct}%
            </Text>
          </View>

          <Pressable
            onPress={() => void retireShoe(shoe.id, !shoe.isRetired)}
            style={[
              styles.retireBtn,
              {
                borderColor: theme.colors.borderStrong,
                backgroundColor: theme.colors.surfaceElevated,
              },
            ]}
          >
            <Ionicons
              name={shoe.isRetired ? 'refresh-outline' : 'archive-outline'}
              size={13}
              color={theme.colors.textSecondary}
            />
            <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
              {shoe.isRetired ? t('stats.unretireShoe') : t('stats.retireShoe')}
            </Text>
          </Pressable>
        </View>

        {/* Progress Bar */}
        <View
          style={[
            styles.progressTrack,
            { backgroundColor: theme.colors.surfaceMuted, borderColor: theme.colors.border },
          ]}
        >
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

        {/* Remaining Mileage + Retirement Warning Pill */}
        <View style={styles.shoeMetaRow}>
          <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
            {remainingMeters >= 0
              ? locale === 'zh-CN'
                ? `剩余 ${formatDistance(remainingMeters, unitSystem, 0)}`
                : `${formatDistance(remainingMeters, unitSystem, 0)} remaining`
              : locale === 'zh-CN'
                ? `超出 ${formatDistance(Math.abs(remainingMeters), unitSystem, 0)}`
                : `Over limit by ${formatDistance(Math.abs(remainingMeters), unitSystem, 0)}`}
          </Text>

          {isNearLimit && !shoe.isRetired && (
            <View style={[styles.warningPill, { backgroundColor: theme.colors.amberSoft }]}>
              <Ionicons name="warning-outline" size={12} color={theme.colors.amber} />
              <Text style={[theme.typography.micro, { color: theme.colors.amber }]}>
                {t('stats.shoeNearLimit')}
              </Text>
            </View>
          )}
        </View>

        {/* Default Workout Type Tags */}
        {shoe.defaultForTypes.length > 0 && (
          <View style={styles.tagsWrap}>
            {shoe.defaultForTypes.map((wt) => (
              <View
                key={`${shoe.id}-${wt}`}
                style={[
                  styles.typeTag,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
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
        <View style={{ flex: 1 }}>
          <Text style={[theme.typography.h2, { color: theme.colors.textPrimary }]}>
            {t('stats.shoesTitle')}
          </Text>
          <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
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
              backgroundColor: pressed ? theme.colors.surfaceElevated : theme.colors.surface,
              borderColor: theme.colors.accentBorder,
            },
          ]}
        >
          <Ionicons name="add" size={16} color={theme.colors.accentText} />
          <Text style={[theme.typography.captionStrong, { color: theme.colors.accentText }]}>
            {t('stats.addShoe')}
          </Text>
        </Pressable>
      </View>

      {/* Active Shoes */}
      {activeShoes.length === 0 ? (
        <View
          style={[
            styles.emptyBox,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
          ]}
        >
          <Text style={[theme.typography.body, { color: theme.colors.textSecondary }]}>
            {t('common.noData')}
          </Text>
        </View>
      ) : (
        activeShoes.map(renderShoeCard)
      )}

      {/* Retired Shoes Toggle */}
      {retiredShoes.length > 0 && (
        <View style={{ gap: 10 }}>
          <Pressable
            onPress={() => setShowRetired((prev) => !prev)}
            style={styles.retiredToggleRow}
          >
            <Ionicons
              name={showRetired ? 'chevron-down' : 'chevron-forward'}
              size={15}
              color={theme.colors.textMuted}
            />
            <Text style={[theme.typography.captionStrong, { color: theme.colors.textMuted }]}>
              {t('common.retired')} ({retiredShoes.length})
            </Text>
          </Pressable>
          {showRetired && retiredShoes.map(renderShoeCard)}
        </View>
      )}

      {/* Add Shoe Modal */}
      <Modal
        visible={addModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setAddModalVisible(false)}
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
                {t('stats.addShoe')}
              </Text>
              <Pressable onPress={() => setAddModalVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={22} color={theme.colors.textSecondary} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
              <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                {t('stats.shoeName')}
              </Text>
              <TextInput
                value={nameInput}
                onChangeText={(v) => {
                  setNameInput(v);
                  setFormError(null);
                }}
                placeholder="e.g. Saucony Endorphin Speed 4"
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

              <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                {t('stats.shoeBrand')} ({t('common.optional')})
              </Text>
              <TextInput
                value={brandInput}
                onChangeText={setBrandInput}
                placeholder="e.g. Saucony"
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

              <View style={styles.twoColRow}>
                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                    {locale === 'zh-CN' ? `已有里程 (${unitLabel})` : `Initial (${unitLabel})`}
                  </Text>
                  <TextInput
                    value={initialDistInput}
                    onChangeText={setInitialDistInput}
                    keyboardType="decimal-pad"
                    placeholder="0"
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
                </View>

                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                    {t('stats.shoeMaxKm', { unit: unitLabel })}
                  </Text>
                  <TextInput
                    value={maxDistInput}
                    onChangeText={setMaxDistInput}
                    keyboardType="decimal-pad"
                    placeholder={unitSystem === 'imperial' ? '375' : '600'}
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
                </View>
              </View>

              <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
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
                          backgroundColor: selected
                            ? theme.colors.accentSoft
                            : theme.colors.surfaceMuted,
                          borderColor: selected ? theme.colors.accent : theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          theme.typography.captionStrong,
                          { color: selected ? theme.colors.accentText : theme.colors.textSecondary },
                        ]}
                      >
                        {getWorkoutTypeLabel(wt)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {formError && (
                <Text style={[theme.typography.caption, { color: theme.colors.danger }]}>
                  {formError}
                </Text>
              )}

              <View style={styles.modalFooterRow}>
                <Pressable
                  onPress={() => setAddModalVisible(false)}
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
                  onPress={() => void handleCreateShoe()}
                  style={[styles.primaryBtn, { flex: 1, backgroundColor: theme.colors.accent }]}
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
  addShoeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 9999,
    borderWidth: 1,
    gap: 4,
  },
  emptyBox: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 18,
    alignItems: 'center',
  },
  shoeCard: {
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  shoeTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  shoeNameCol: {
    flex: 1,
    gap: 3,
  },
  shoeTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  brandPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  retireBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 9999,
    borderWidth: 1,
    gap: 4,
  },
  progressTrack: {
    height: 8,
    borderRadius: 9999,
    borderWidth: 1,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 9999,
  },
  shoeMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  warningPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 9999,
    gap: 4,
  },
  tagsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  typeTag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
    borderWidth: 1,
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
  input: {
    borderWidth: 1,
    borderRadius: 10,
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
    borderRadius: 9999,
    borderWidth: 1,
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
});
