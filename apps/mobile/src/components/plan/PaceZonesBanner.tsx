import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { OpenRunnerPlanV1, PaceZone } from '@openrunner/core';
import { formatPace, formatPaceRange, resolvePlanPaceZones } from '@openrunner/core';
import { useCoreApp, useTheme } from '../../store/AppContext';
import type { TranslationKey } from '../../i18n';
import { pl } from './planHelpers';

export interface PaceZonesBannerProps {
  plan: OpenRunnerPlanV1;
  onClose?: () => void;
}

const EXPANDED_ZONES: Array<Exclude<PaceZone, 'FREE'>> = ['RECOVERY', 'E', 'M', 'T', 'I', 'R'];

/**
 * Clean collapsible Pace Zones detail card shown ONLY when the user taps
 * the compact "Zones" trigger in the 1-line week switcher bar.
 */
export function PaceZonesBanner({ plan, onClose }: PaceZonesBannerProps): React.ReactElement {
  const { profile, unitSystem, locale, t } = useCoreApp();
  const { theme } = useTheme();
  const { colors } = theme;

  const policy = plan.meta.pacePolicy ?? 'dynamic';
  const isLocked = policy === 'locked';
  const paceZones = resolvePlanPaceZones(
    plan,
    profile.fitnessVdot,
    profile.thresholdPaceSecPerKm,
  );
  const effectiveVdot = paceZones.vdot.toFixed(1);

  return (
    <View style={[styles.card, theme.surface.cardStyle]}>
      {/* Compact Header Strip */}
      <View style={[styles.headerRow, { borderBottomColor: colors.border }]}>
        <View style={styles.headerLeft}>
          <Text style={[styles.eyebrow, { color: colors.accent }]}>
            {pl(locale, 'PACE ZONES', '配速区间')}
          </Text>
          <Text
            style={[
              styles.metaText,
              { color: colors.textSecondary, fontFamily: theme.surface.numericFontFamily },
            ]}
          >
            VDOT {effectiveVdot} · T {formatPace(paceZones.thresholdPaceSecPerKm, unitSystem, false)}
            {isLocked ? ` · ${pl(locale, 'Locked', '锁定')}` : ''}
          </Text>
        </View>

        {onClose && (
          <Pressable
            onPress={onClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          >
            <Ionicons name="close" size={16} color={colors.textMuted} />
          </Pressable>
        )}
      </View>

      {/* Clean Typographic Zone Rows */}
      <View style={styles.zoneList}>
        {EXPANDED_ZONES.map((zone, idx) => {
          const token = colors.paceZones[zone];
          const range = paceZones.zones[zone];
          const isLast = idx === EXPANDED_ZONES.length - 1;
          const shortCode = zone === 'RECOVERY' ? 'REC' : zone;

          return (
            <View
              key={zone}
              style={[
                styles.zoneRow,
                !isLast && {
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              <View style={styles.zoneCodeCol}>
                <View style={[styles.zoneDot, { backgroundColor: token.solid }]} />
                <Text
                  style={[
                    styles.zoneCode,
                    { color: colors.textPrimary, fontFamily: theme.surface.numericFontFamily },
                  ]}
                >
                  {shortCode}
                </Text>
              </View>

              <Text
                numberOfLines={1}
                style={[styles.zoneName, { color: colors.textSecondary }]}
              >
                {t(`zone.${zone}` as TranslationKey)}
              </Text>

              <Text
                style={[
                  styles.zonePace,
                  {
                    color: zone === 'I' ? colors.accent : colors.textPrimary,
                    fontFamily: theme.surface.numericFontFamily,
                  },
                ]}
              >
                {formatPaceRange(range, unitSystem)}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: 'hidden',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  metaText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  zoneList: {
    paddingHorizontal: 14,
  },
  zoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    gap: 8,
  },
  zoneCodeCol: {
    width: 42,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  zoneDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  zoneCode: {
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  zoneName: {
    flex: 1,
    fontSize: 12,
    fontWeight: '500',
  },
  zonePace: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
