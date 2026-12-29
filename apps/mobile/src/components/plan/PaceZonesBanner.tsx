import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { OpenRunnerPlanV1, PaceZone } from '@openrunner/core';
import { formatPace, formatPaceRange, resolvePlanPaceZones } from '@openrunner/core';
import { useApp, useTheme } from '../../store/AppContext';
import type { TranslationKey } from '../../i18n';
import { pl } from './planHelpers';

export interface PaceZonesBannerProps {
  plan: OpenRunnerPlanV1;
}

const PRIMARY_ZONES: Array<Exclude<PaceZone, 'FREE' | 'RECOVERY'>> = ['E', 'M', 'T', 'I', 'R'];
const EXPANDED_ZONES: Array<Exclude<PaceZone, 'FREE'>> = ['RECOVERY', 'E', 'M', 'T', 'I', 'R'];

export function PaceZonesBanner({ plan }: PaceZonesBannerProps): React.ReactElement {
  const { profile, unitSystem, locale, t } = useApp();
  const { theme } = useTheme();
  const [expanded, setExpanded] = useState(false);

  const policy = plan.meta.pacePolicy ?? 'dynamic';
  const isLocked = policy === 'locked';
  const paceZones = resolvePlanPaceZones(
    plan,
    profile.fitnessVdot,
    profile.thresholdPaceSecPerKm,
  );
  const effectiveVdot = Number(paceZones.vdot.toFixed(1));

  const policyLabel = isLocked
    ? t('plan.pacePolicyLocked', { vdot: effectiveVdot })
    : t('plan.pacePolicyDynamic', { vdot: effectiveVdot });

  const chipRadius = Math.max(6, theme.surface.buttonRadius - 4);

  return (
    <View style={[styles.card, theme.surface.cardStyle]}>
      {/* Collapsible Header & Compact Borderless Zone Chips */}
      <Pressable
        onPress={() => setExpanded((prev) => !prev)}
        style={({ pressed }) => [
          styles.headerButton,
          { opacity: pressed ? 0.85 : 1 },
        ]}
        accessibilityRole="button"
        accessibilityLabel={t('plan.paceZones')}
      >
        <View style={styles.headerTopRow}>
          <View style={styles.titleCluster}>
            <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
              {t('plan.paceZones')}
            </Text>
          </View>

          <View style={styles.rightCluster}>
            <View
              style={[
                styles.policyPill,
                {
                  backgroundColor: theme.colors.surfaceMuted,
                  borderRadius: theme.surface.pillRadius,
                },
              ]}
            >
              <Ionicons
                name={isLocked ? 'lock-closed' : 'flash'}
                size={10}
                color={isLocked ? theme.colors.amber : theme.colors.emerald}
              />
              <Text
                style={[
                  theme.typography.micro,
                  { color: theme.colors.textSecondary },
                ]}
              >
                {policyLabel}
              </Text>
            </View>

            <Ionicons
              name={expanded ? 'chevron-up' : 'chevron-down'}
              size={15}
              color={theme.colors.textMuted}
            />
          </View>
        </View>

        {/* Compact borderless E / M / T / I / R chips: tiny colored dot + bold monospace pace */}
        <View style={styles.compactStrip}>
          {PRIMARY_ZONES.map((zone) => {
            const token = theme.colors.paceZones[zone];
            const range = paceZones.zones[zone];
            return (
              <View
                key={zone}
                style={[
                  styles.compactChip,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderRadius: chipRadius,
                  },
                ]}
              >
                <View style={styles.compactChipTop}>
                  <View style={[styles.zoneDot, { backgroundColor: token.solid }]} />
                  <Text
                    style={[
                      theme.typography.label,
                      { color: theme.colors.textSecondary, letterSpacing: 0.6 },
                    ]}
                  >
                    {zone}
                  </Text>
                </View>
                <Text
                  numberOfLines={1}
                  style={[
                    theme.typography.monoStrong,
                    styles.compactPaceText,
                    { color: theme.colors.textPrimary },
                  ]}
                >
                  {formatPaceRange(range, unitSystem, false)}
                </Text>
              </View>
            );
          })}
        </View>
      </Pressable>

      {/* Expanded Full Zone Table */}
      {expanded && (
        <View
          style={[
            styles.expandedBody,
            { borderTopColor: theme.colors.border },
          ]}
        >
          <View style={[styles.policyMetaRow, theme.surface.subtleWellStyle]}>
            <View style={styles.policyMetaLeft}>
              <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                {isLocked
                  ? pl(
                      locale,
                      'Locked to plan reference VDOT. Paces remain fixed even if your fitness anchor changes.',
                      '锁定为计划参考 VDOT，配速不会随当前能力锚点变动。',
                    )
                  : pl(
                      locale,
                      'Dynamic paces scale automatically with your live Fitness VDOT anchor.',
                      '动态配速会根据你当前的 VDOT 能力锚点实时更新。',
                    )}
              </Text>
            </View>
            <View style={styles.thresholdReadout}>
              <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                {pl(locale, 'THRESHOLD', '乳酸阈')}
              </Text>
              <Text style={[theme.typography.monoStrong, { color: theme.colors.textPrimary }]}>
                {formatPace(paceZones.thresholdPaceSecPerKm, unitSystem)}
              </Text>
            </View>
          </View>

          <View style={styles.zoneList}>
            {EXPANDED_ZONES.map((zone, idx) => {
              const token = theme.colors.paceZones[zone];
              const range = paceZones.zones[zone];
              const isShortKey = zone !== 'RECOVERY';
              const isLast = idx === EXPANDED_ZONES.length - 1;
              return (
                <View
                  key={zone}
                  style={[
                    styles.zoneRow,
                    !isLast && {
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      borderBottomColor: theme.colors.border,
                    },
                  ]}
                >
                  <View style={styles.zoneCodeCol}>
                    <View style={[styles.zoneRowDot, { backgroundColor: token.solid }]} />
                    <Text
                      style={[
                        theme.typography.monoStrong,
                        { color: theme.colors.textPrimary, fontSize: 12 },
                      ]}
                    >
                      {isShortKey ? zone : 'REC'}
                    </Text>
                  </View>

                  <View style={styles.zoneInfo}>
                    <Text
                      style={[
                        theme.typography.bodyStrong,
                        { color: theme.colors.textPrimary },
                      ]}
                    >
                      {t(`zone.${zone}` as TranslationKey)}
                    </Text>
                    <Text
                      numberOfLines={2}
                      style={[
                        theme.typography.caption,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      {t(`zoneDesc.${zone}` as TranslationKey)}
                    </Text>
                  </View>

                  <View style={styles.zonePaceCol}>
                    <Text
                      style={[
                        theme.typography.monoStrong,
                        { color: theme.colors.textPrimary },
                      ]}
                    >
                      {formatPaceRange(range, unitSystem)}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: 'hidden',
  },
  headerButton: {
    padding: 14,
    gap: 10,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  titleCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rightCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  policyPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  compactStrip: {
    flexDirection: 'row',
    gap: 6,
    flexWrap: 'wrap',
  },
  compactChip: {
    flexGrow: 1,
    flexBasis: '17%',
    minWidth: 90,
    paddingHorizontal: 9,
    paddingVertical: 7,
    gap: 2,
  },
  compactChipTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  zoneDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  compactPaceText: {
    fontSize: 11,
    lineHeight: 15,
  },
  expandedBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingBottom: 12,
    paddingTop: 12,
    gap: 10,
  },
  policyMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 10,
    gap: 12,
  },
  policyMetaLeft: {
    flex: 1,
    flexShrink: 1,
  },
  thresholdReadout: {
    alignItems: 'flex-end',
  },
  zoneList: {
    gap: 0,
  },
  zoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    gap: 10,
  },
  zoneCodeCol: {
    width: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  zoneRowDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  zoneInfo: {
    flex: 1,
    flexShrink: 1,
    gap: 1,
  },
  zonePaceCol: {
    alignItems: 'flex-end',
  },
});
