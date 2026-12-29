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

  return (
    <View
      style={[
        styles.card,
        theme.shadows.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          borderRadius: theme.radius.lg,
        },
      ]}
    >
      {/* Header Pressable */}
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
            <Ionicons
              name="speedometer-outline"
              size={16}
              color={theme.colors.accentText}
            />
            <Text
              style={[
                theme.typography.h3,
                { color: theme.colors.textPrimary },
              ]}
            >
              {t('plan.paceZones')}
            </Text>
          </View>

          <View style={styles.rightCluster}>
            <View
              style={[
                styles.policyPill,
                {
                  backgroundColor: isLocked ? theme.colors.amberSoft : theme.colors.emeraldSoft,
                  borderColor: isLocked ? theme.colors.amber : theme.colors.emerald,
                },
              ]}
            >
              <Ionicons
                name={isLocked ? 'lock-closed' : 'flash'}
                size={11}
                color={isLocked ? theme.colors.amber : theme.colors.emerald}
              />
              <Text
                style={[
                  theme.typography.micro,
                  {
                    color: isLocked ? theme.colors.amber : theme.colors.emerald,
                  },
                ]}
              >
                {policyLabel}
              </Text>
            </View>

            <View
              style={[
                styles.chevronCircle,
                { backgroundColor: theme.colors.surfaceMuted },
              ]}
            >
              <Ionicons
                name={expanded ? 'chevron-up' : 'chevron-down'}
                size={14}
                color={theme.colors.textSecondary}
              />
            </View>
          </View>
        </View>

        {/* Compact E / M / T / I / R preview strip always visible */}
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
                    backgroundColor: token.bg,
                    borderColor: token.border,
                    borderRadius: theme.radius.sm,
                  },
                ]}
              >
                <View style={styles.compactChipTop}>
                  <View style={[styles.zoneDot, { backgroundColor: token.solid }]} />
                  <Text
                    style={[
                      theme.typography.label,
                      { color: token.fg, letterSpacing: 0.4 },
                    ]}
                  >
                    {zone}
                  </Text>
                </View>
                <Text
                  numberOfLines={1}
                  style={[
                    theme.typography.mono,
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
          <View
            style={[
              styles.policyMetaRow,
              { backgroundColor: theme.colors.surfaceMuted, borderRadius: theme.radius.sm },
            ]}
          >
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
              <Text style={[theme.typography.monoStrong, { color: theme.colors.amber }]}>
                {formatPace(paceZones.thresholdPaceSecPerKm, unitSystem)}
              </Text>
            </View>
          </View>

          <View style={styles.zoneList}>
            {EXPANDED_ZONES.map((zone) => {
              const token = theme.colors.paceZones[zone];
              const range = paceZones.zones[zone];
              const isShortKey = zone !== 'RECOVERY';
              return (
                <View
                  key={zone}
                  style={[
                    styles.zoneRow,
                    { borderBottomColor: theme.colors.border },
                  ]}
                >
                  <View
                    style={[
                      styles.zoneBadge,
                      {
                        backgroundColor: token.bg,
                        borderColor: token.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        theme.typography.captionStrong,
                        { color: token.fg },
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
                        { color: token.fg },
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
    borderWidth: 1,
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
    borderRadius: 999,
    borderWidth: 1,
  },
  chevronCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  compactStrip: {
    flexDirection: 'row',
    gap: 6,
    flexWrap: 'wrap',
  },
  compactChip: {
    flexGrow: 1,
    flexBasis: '18%',
    minWidth: 96,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 2,
  },
  compactChipTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  zoneDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  compactPaceText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
  },
  expandedBody: {
    borderTopWidth: 1,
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
    gap: 2,
  },
  zoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  zoneBadge: {
    width: 40,
    height: 28,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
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
