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
import {
  estimateThresholdPaceFromVdot,
  formatPace,
  type AthleteProfile,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import { KeyboardSafeView } from '../common/KeyboardSafeView';

const CURRENT_YEAR = new Date().getFullYear();

type GenderOption = NonNullable<AthleteProfile['gender']>;

interface HrZoneRow {
  zone: string;
  labelZh: string;
  labelEn: string;
  min: number;
  max: number;
}

function computeHrZones(maxHr: number | undefined, restingHr: number | undefined): HrZoneRow[] | null {
  if (!maxHr || maxHr < 120 || maxHr > 230) return null;
  const bands: Array<{ zone: string; labelZh: string; labelEn: string; lo: number; hi: number }> = [
    { zone: 'Z1', labelZh: '恢复', labelEn: 'Recovery', lo: 0.5, hi: 0.6 },
    { zone: 'Z2', labelZh: '有氧', labelEn: 'Aerobic', lo: 0.6, hi: 0.7 },
    { zone: 'Z3', labelZh: '节奏', labelEn: 'Tempo', lo: 0.7, hi: 0.8 },
    { zone: 'Z4', labelZh: '阈值', labelEn: 'Threshold', lo: 0.8, hi: 0.9 },
    { zone: 'Z5', labelZh: '无氧', labelEn: 'Anaerobic', lo: 0.9, hi: 1.0 },
  ];
  const hasHrr = Boolean(restingHr && restingHr >= 30 && restingHr < maxHr - 30);
  const hrr = hasHrr ? maxHr - (restingHr as number) : 0;
  return bands.map((b) => ({
    zone: b.zone,
    labelZh: b.labelZh,
    labelEn: b.labelEn,
    min: hasHrr ? Math.round((restingHr as number) + hrr * b.lo) : Math.round(maxHr * b.lo),
    max: hasHrr ? Math.round((restingHr as number) + hrr * b.hi) : Math.round(maxHr * b.hi),
  }));
}

function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'R';
  if (/[\u4e00-\u9fa5]/.test(trimmed)) {
    return trimmed.slice(-1);
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function AthleteProfileCard(): React.ReactElement {
  const { profile, updateProfile, theme, locale, unitSystem } = useCoreApp();
  const { colors, surface, typography, skinId, mode } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;
  const controlRadius = isZine || isChrono ? 6 : 10;
  const innerRadius = Math.max(4, controlRadius - 3);
  const numericFont = surface.numericFontFamily;

  const [modalVisible, setModalVisible] = useState(false);

  // Draft form state inside modal
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [gender, setGender] = useState<GenderOption | undefined>(profile.gender);
  const [birthYearText, setBirthYearText] = useState(profile.birthYear ? String(profile.birthYear) : '');
  const [heightText, setHeightText] = useState(profile.heightCm ? String(profile.heightCm) : '');
  const [weightText, setWeightText] = useState(profile.weightKg ? String(profile.weightKg) : '');
  const [bio, setBio] = useState(profile.bio ?? '');
  const [vdotText, setVdotText] = useState(profile.fitnessVdot.toFixed(1));
  const [maxHrText, setMaxHrText] = useState(profile.maxHr ? String(profile.maxHr) : '');
  const [restingHrText, setRestingHrText] = useState(profile.restingHr ? String(profile.restingHr) : '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!modalVisible) return;
    setDisplayName(profile.displayName);
    setGender(profile.gender);
    setBirthYearText(profile.birthYear ? String(profile.birthYear) : '');
    setHeightText(profile.heightCm ? String(profile.heightCm) : '');
    setWeightText(profile.weightKg ? String(profile.weightKg) : '');
    setBio(profile.bio ?? '');
    setVdotText(profile.fitnessVdot.toFixed(1));
    setMaxHrText(profile.maxHr ? String(profile.maxHr) : '');
    setRestingHrText(profile.restingHr ? String(profile.restingHr) : '');
  }, [modalVisible, profile]);

  const age = profile.birthYear && profile.birthYear >= 1920 && profile.birthYear <= CURRENT_YEAR - 5
    ? CURRENT_YEAR - profile.birthYear
    : undefined;

  const bodyMetaLine = useMemo(() => {
    const parts: string[] = [];
    if (profile.gender === 'male') parts.push(isZh ? '男' : 'Male');
    else if (profile.gender === 'female') parts.push(isZh ? '女' : 'Female');
    else if (profile.gender === 'other') parts.push(isZh ? '其他' : 'Other');
    if (age) parts.push(isZh ? `${age} 岁` : `${age} yrs`);
    if (profile.heightCm) parts.push(`${Math.round(profile.heightCm)} cm`);
    if (profile.weightKg) {
      const w = Number.isInteger(profile.weightKg) ? String(profile.weightKg) : profile.weightKg.toFixed(1);
      parts.push(`${w} kg`);
    }
    if (parts.length === 0) {
      return isZh ? '完善性别、身高体重与心率区间' : 'Add body metrics & HR zones';
    }
    return parts.join(' · ');
  }, [age, isZh, profile.gender, profile.heightCm, profile.weightKg]);

  const thresholdPaceSec =
    profile.thresholdPaceSecPerKm ?? estimateThresholdPaceFromVdot(profile.fitnessVdot || 45);
  const thresholdLabel = thresholdPaceSec ? formatPace(thresholdPaceSec, unitSystem) : '—';

  const weightLabel = profile.weightKg
    ? `${Number.isInteger(profile.weightKg) ? profile.weightKg : profile.weightKg.toFixed(1)} kg`
    : '—';

  const hrLabel =
    profile.restingHr && profile.maxHr
      ? `${profile.restingHr}/${profile.maxHr}`
      : profile.maxHr
        ? `${profile.maxHr}`
        : profile.restingHr
          ? `${profile.restingHr}`
          : '—';

  // Live calculations inside edit modal
  const draftBirthYear = Number(birthYearText);
  const draftAge =
    Number.isFinite(draftBirthYear) && draftBirthYear >= 1920 && draftBirthYear <= CURRENT_YEAR - 5
      ? CURRENT_YEAR - Math.round(draftBirthYear)
      : undefined;

  const draftHeight = Number(heightText);
  const draftWeight = Number(weightText);
  const liveBmi =
    Number.isFinite(draftHeight) && draftHeight >= 100 && draftHeight <= 250 &&
    Number.isFinite(draftWeight) && draftWeight >= 25 && draftWeight <= 250
      ? draftWeight / Math.pow(draftHeight / 100, 2)
      : undefined;

  const draftMaxHr = Number(maxHrText);
  const draftRestingHr = Number(restingHrText);
  const liveHrZones = computeHrZones(
    Number.isFinite(draftMaxHr) ? Math.round(draftMaxHr) : undefined,
    Number.isFinite(draftRestingHr) ? Math.round(draftRestingHr) : undefined,
  );

  const handleEstimateMaxHr = () => {
    if (!draftAge) return;
    const estimated = Math.round(208 - 0.7 * draftAge);
    setMaxHrText(String(Math.min(220, Math.max(130, estimated))));
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const parsedVdot = Number(vdotText);
      const parsedBirthYear = Number(birthYearText);
      const parsedHeight = Number(heightText);
      const parsedWeight = Number(weightText);
      const parsedMaxHr = Number(maxHrText);
      const parsedRestingHr = Number(restingHrText);

      const nextVdot =
        Number.isFinite(parsedVdot) && parsedVdot >= 20 && parsedVdot <= 90
          ? Math.round(parsedVdot * 10) / 10
          : profile.fitnessVdot;
      const vdotChanged = Math.abs(nextVdot - profile.fitnessVdot) >= 0.05;

      await updateProfile({
        displayName: displayName.trim() || profile.displayName,
        gender,
        birthYear:
          birthYearText.trim() && Number.isFinite(parsedBirthYear) && parsedBirthYear >= 1920 && parsedBirthYear <= CURRENT_YEAR - 5
            ? Math.round(parsedBirthYear)
            : undefined,
        heightCm:
          heightText.trim() && Number.isFinite(parsedHeight) && parsedHeight >= 100 && parsedHeight <= 250
            ? Math.round(parsedHeight * 10) / 10
            : undefined,
        weightKg:
          weightText.trim() && Number.isFinite(parsedWeight) && parsedWeight >= 25 && parsedWeight <= 250
            ? Math.round(parsedWeight * 10) / 10
            : undefined,
        bio: bio.trim() || undefined,
        fitnessVdot: nextVdot,
        ...(vdotChanged
          ? { thresholdPaceSecPerKm: estimateThresholdPaceFromVdot(nextVdot) }
          : {}),
        maxHr:
          maxHrText.trim() && Number.isFinite(parsedMaxHr) && parsedMaxHr >= 120 && parsedMaxHr <= 230
            ? Math.round(parsedMaxHr)
            : undefined,
        restingHr:
          restingHrText.trim() && Number.isFinite(parsedRestingHr) && parsedRestingHr >= 30 && parsedRestingHr <= 110
            ? Math.round(parsedRestingHr)
            : undefined,
      });
      setModalVisible(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <View style={[surface.cardStyle, styles.card]}>
        {/* Top identity row */}
        <View style={styles.topRow}>
          <View
            style={[
              styles.avatar,
              {
                backgroundColor: colors.surfaceMuted,
                borderColor: hairlineColor,
                borderRadius: controlRadius,
              },
            ]}
          >
            <Text style={[styles.avatarText, { color: colors.textPrimary }]}>
              {getInitials(profile.displayName)}
            </Text>
          </View>

          <View style={styles.identityCol}>
            <Text
              numberOfLines={1}
              style={[
                styles.nameText,
                { color: colors.textPrimary, fontFamily: surface.displayFontFamily },
              ]}
            >
              {profile.displayName}
            </Text>
            <Text
              numberOfLines={1}
              style={[styles.metaText, { color: colors.textSecondary }]}
            >
              {bodyMetaLine}
            </Text>
          </View>

          <Pressable
            onPress={() => setModalVisible(true)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={isZh ? '编辑跑者档案' : 'Edit athlete profile'}
            style={({ pressed }) => [
              styles.editBtn,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: controlRadius,
                opacity: pressed ? 0.68 : 1,
              },
            ]}
          >
            <Text style={[styles.editBtnText, { color: colors.textPrimary }]}>
              {isZh ? '编辑' : 'Edit'}
            </Text>
          </Pressable>
        </View>

        {profile.bio ? (
          <Text
            numberOfLines={2}
            style={[styles.bioText, { color: colors.textSecondary }]}
          >
            {profile.bio}
          </Text>
        ) : null}

        {/* Hairline 4-column KPI strip */}
        <View style={[styles.kpiStrip, { borderTopColor: hairlineColor }]}>
          <View style={styles.kpiCell}>
            <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>VDOT</Text>
            <Text
              style={[
                styles.kpiValue,
                { color: colors.textPrimary, fontFamily: numericFont },
              ]}
            >
              {profile.fitnessVdot.toFixed(1)}
            </Text>
          </View>

          <View style={[styles.kpiDivider, { backgroundColor: hairlineColor }]} />

          <View style={styles.kpiCell}>
            <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>
              {isZh ? '阈值' : 'Threshold'}
            </Text>
            <Text
              style={[
                styles.kpiValue,
                { color: colors.textPrimary, fontFamily: numericFont },
              ]}
            >
              {thresholdLabel}
            </Text>
          </View>

          <View style={[styles.kpiDivider, { backgroundColor: hairlineColor }]} />

          <View style={styles.kpiCell}>
            <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>
              {isZh ? '体重' : 'Weight'}
            </Text>
            <Text
              style={[
                styles.kpiValue,
                { color: colors.textPrimary, fontFamily: numericFont },
              ]}
            >
              {weightLabel}
            </Text>
          </View>

          <View style={[styles.kpiDivider, { backgroundColor: hairlineColor }]} />

          <View style={styles.kpiCell}>
            <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>
              {isZh ? '心率' : 'HR'}
            </Text>
            <Text
              style={[
                styles.kpiValue,
                { color: colors.textPrimary, fontFamily: numericFont },
              ]}
            >
              {hrLabel}
            </Text>
          </View>
        </View>
      </View>

      {/* Edit Athlete Profile Modal */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setModalVisible(false)}
      >
        <View style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
          <KeyboardSafeView isModal style={styles.modalWrap}>
            <View
              style={[
                surface.cardStyle,
                styles.sheet,
                { backgroundColor: colors.surface },
              ]}
            >
              <View style={[styles.sheetHeader, { borderBottomColor: hairlineColor }]}>
                <Text style={[styles.sheetTitle, { color: colors.textPrimary }]}>
                  {isZh ? '跑者档案' : 'Athlete Profile'}
                </Text>
                <Pressable
                  onPress={() => setModalVisible(false)}
                  hitSlop={8}
                  style={[
                    styles.closeBtn,
                    { backgroundColor: colors.surfaceMuted, borderRadius: controlRadius },
                  ]}
                >
                  <Ionicons name="close" size={18} color={colors.textPrimary} />
                </Pressable>
              </View>

              <ScrollView
                style={styles.sheetScroll}
                contentContainerStyle={styles.sheetContent}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                {/* Display name */}
                <View style={styles.fieldGroup}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                    {isZh ? '昵称' : 'Display Name'}
                  </Text>
                  <TextInput
                    value={displayName}
                    onChangeText={setDisplayName}
                    placeholder={isZh ? '你的名字' : 'Your name'}
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: controlRadius,
                      },
                    ]}
                  />
                </View>

                {/* Gender + Birth year */}
                <View style={styles.twoCol}>
                  <View style={{ flex: 1.35, gap: 6 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '性别' : 'Gender'}
                    </Text>
                    <View
                      style={[
                        styles.segmentedTrack,
                        {
                          backgroundColor: colors.surfaceMuted,
                          borderRadius: controlRadius,
                        },
                      ]}
                    >
                      {(
                        [
                          { id: 'male' as const, label: isZh ? '男' : 'Male' },
                          { id: 'female' as const, label: isZh ? '女' : 'Female' },
                          { id: 'other' as const, label: isZh ? '其他' : 'Other' },
                        ]
                      ).map((opt) => {
                        const active = gender === opt.id;
                        return (
                          <Pressable
                            key={opt.id}
                            onPress={() => setGender(active ? undefined : opt.id)}
                            style={[
                              styles.segmentedItem,
                              {
                                backgroundColor: active ? colors.surface : 'transparent',
                                borderRadius: innerRadius,
                                shadowOpacity: active ? (mode === 'dark' ? 0.24 : 0.08) : 0,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.segmentedText,
                                {
                                  color: active ? colors.textPrimary : colors.textSecondary,
                                  fontWeight: active ? '600' : '400',
                                },
                              ]}
                            >
                              {opt.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>

                  <View style={{ flex: 1, gap: 6 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '出生年份' : 'Birth Year'}
                    </Text>
                    <TextInput
                      value={birthYearText}
                      onChangeText={setBirthYearText}
                      keyboardType="number-pad"
                      placeholder="1995"
                      placeholderTextColor={colors.textMuted}
                      maxLength={4}
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderRadius: controlRadius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                  </View>
                </View>

                {/* Bio */}
                <View style={styles.fieldGroup}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                    {isZh ? '简介' : 'Bio'}
                  </Text>
                  <TextInput
                    value={bio}
                    onChangeText={setBio}
                    placeholder={isZh ? '目标赛事、常跑路线或训练习惯' : 'Goal race, routes, or training notes'}
                    placeholderTextColor={colors.textMuted}
                    maxLength={80}
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: controlRadius,
                      },
                    ]}
                  />
                </View>

                {/* Height / Weight + Live BMI */}
                <View style={styles.twoCol}>
                  <View style={{ flex: 1, gap: 6 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '身高 (cm)' : 'Height (cm)'}
                    </Text>
                    <TextInput
                      value={heightText}
                      onChangeText={setHeightText}
                      keyboardType="decimal-pad"
                      placeholder="175"
                      placeholderTextColor={colors.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderRadius: controlRadius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 6 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '体重 (kg)' : 'Weight (kg)'}
                    </Text>
                    <TextInput
                      value={weightText}
                      onChangeText={setWeightText}
                      keyboardType="decimal-pad"
                      placeholder="68"
                      placeholderTextColor={colors.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderRadius: controlRadius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                  </View>
                </View>
                {liveBmi ? (
                  <Text
                    style={[
                      styles.bmiLine,
                      { color: colors.textSecondary, fontFamily: numericFont },
                    ]}
                  >
                    BMI {liveBmi.toFixed(1)}
                  </Text>
                ) : null}

                {/* VDOT + HR */}
                <View style={[styles.sectionDivider, { borderTopColor: hairlineColor }]} />

                <View style={styles.fieldGroup}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                    VDOT
                  </Text>
                  <TextInput
                    value={vdotText}
                    onChangeText={setVdotText}
                    keyboardType="decimal-pad"
                    placeholder="45.0"
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: controlRadius,
                        fontFamily: typography.mono.fontFamily,
                      },
                    ]}
                  />
                </View>

                <View style={styles.twoCol}>
                  <View style={{ flex: 1, gap: 6 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '静息心率 (bpm)' : 'Resting HR (bpm)'}
                    </Text>
                    <TextInput
                      value={restingHrText}
                      onChangeText={setRestingHrText}
                      keyboardType="number-pad"
                      placeholder="50"
                      placeholderTextColor={colors.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderRadius: controlRadius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                  </View>

                  <View style={{ flex: 1, gap: 6 }}>
                    <View style={styles.labelWithAction}>
                      <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                        {isZh ? '最大心率 (bpm)' : 'Max HR (bpm)'}
                      </Text>
                      {draftAge ? (
                        <Pressable onPress={handleEstimateMaxHr} hitSlop={6}>
                          <Text style={[styles.inlineAction, { color: colors.accent }]}>
                            {isZh ? '按年龄估算' : 'Estimate'}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                    <TextInput
                      value={maxHrText}
                      onChangeText={setMaxHrText}
                      keyboardType="number-pad"
                      placeholder="190"
                      placeholderTextColor={colors.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderRadius: controlRadius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                  </View>
                </View>

                {/* Live Z1-Z5 HR Zones */}
                {liveHrZones ? (
                  <View style={[styles.zoneTable, { backgroundColor: colors.surfaceMuted, borderRadius: controlRadius }]}>
                    <Text style={[styles.zoneTitle, { color: colors.textSecondary }]}>
                      {isZh ? '心率区间' : 'Heart Rate Zones'}
                    </Text>
                    {liveHrZones.map((row, idx) => (
                      <View
                        key={row.zone}
                        style={[
                          styles.zoneRow,
                          idx > 0
                            ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: hairlineColor }
                            : null,
                        ]}
                      >
                        <Text style={[styles.zoneCode, { color: colors.textPrimary, fontFamily: typography.mono.fontFamily }]}>
                          {row.zone}
                        </Text>
                        <Text style={[styles.zoneName, { color: colors.textSecondary }]}>
                          {isZh ? row.labelZh : row.labelEn}
                        </Text>
                        <Text style={[styles.zoneRange, { color: colors.textPrimary, fontFamily: numericFont }]}>
                          {row.min}–{row.max} bpm
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </ScrollView>

              <View style={[styles.sheetFooter, { borderTopColor: hairlineColor }]}>
                <Pressable
                  onPress={() => void handleSave()}
                  disabled={saving}
                  style={({ pressed }) => [
                    styles.saveBtn,
                    {
                      backgroundColor: pressed ? colors.accentPressed : colors.accent,
                      borderRadius: controlRadius,
                      opacity: saving ? 0.6 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.saveBtnText, { color: colors.accentText }]}>
                    {isZh ? '保存' : 'Save'}
                  </Text>
                </Pressable>
              </View>
            </View>
          </KeyboardSafeView>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 16,
    gap: 12,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatar: {
    width: 42,
    height: 42,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
  },
  identityCol: {
    flex: 1,
    gap: 2,
  },
  nameText: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
  },
  metaText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '400',
  },
  editBtn: {
    height: 36,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  bioText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '400',
  },
  kpiStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
  },
  kpiCell: {
    flex: 1,
    alignItems: 'flex-start',
    gap: 2,
  },
  kpiDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
    marginHorizontal: 8,
  },
  kpiLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '500',
  },
  kpiValue: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalWrap: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '90%',
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    padding: 0,
    overflow: 'hidden',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetTitle: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
  },
  closeBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetScroll: {
    flexGrow: 0,
  },
  sheetContent: {
    padding: 16,
    gap: 12,
  },
  fieldGroup: {
    gap: 6,
  },
  twoCol: {
    flexDirection: 'row',
    gap: 12,
  },
  fieldLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  labelWithAction: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  inlineAction: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  input: {
    height: 40,
    paddingHorizontal: 12,
    fontSize: 14,
    lineHeight: 18,
  },
  segmentedTrack: {
    height: 40,
    padding: 3,
    flexDirection: 'row',
    gap: 2,
  },
  segmentedItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  segmentedText: {
    fontSize: 12,
    lineHeight: 16,
  },
  bmiLine: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    marginTop: -4,
    fontVariant: ['tabular-nums'],
  },
  sectionDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginVertical: 4,
  },
  zoneTable: {
    padding: 12,
    gap: 4,
  },
  zoneTitle: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    marginBottom: 4,
  },
  zoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    gap: 8,
  },
  zoneCode: {
    width: 28,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  zoneName: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '400',
  },
  zoneRange: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  sheetFooter: {
    padding: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  saveBtn: {
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '700',
  },
});
