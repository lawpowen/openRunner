import React, { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import {
  escapeXml,
  formatDistance,
  formatDuration,
  formatPace,
  serializeActivityToGpx,
  type ActivityRecord,
  type PersonalRecord,
  type ShoeRecord,
  type UnitSystem,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { RouteSvg, projectTrackpointsToSvg } from './RouteSvg';
import {
  copyTextToClipboard,
  exportOrShareTextFile,
  formatElevation,
  formatShortDate,
  sanitizeFilenameSegment,
} from './statsHelpers';

export interface ShareRunCardModalProps {
  visible: boolean;
  activity: ActivityRecord | null;
  onClose: () => void;
}

type CardVariant = 'dark_card' | 'transparent_sticker';
type StickerPalette = 'white_orange' | 'pure_white' | 'obsidian';

function buildStandaloneSvg(params: {
  activity: ActivityRecord;
  variant: CardVariant;
  stickerPalette: StickerPalette;
  unitSystem: UnitSystem;
  matchedPr?: PersonalRecord;
  shoe?: ShoeRecord;
}): string {
  const { activity, variant, stickerPalette, unitSystem, matchedPr, shoe } = params;
  const width = 640;
  const height = variant === 'dark_card' ? 800 : 540;
  const routeW = 540;
  const routeH = variant === 'dark_card' ? 300 : 280;
  const projected = projectTrackpointsToSvg(activity.trackpoints, routeW, routeH, 24);
  const distStr = formatDistance(activity.distanceMeters, unitSystem, 2);
  const paceStr = formatPace(activity.avgPaceSecPerKm, unitSystem);
  const durStr = formatDuration(activity.movingSec || activity.elapsedSec);
  const gapStr = activity.avgGapSecPerKm
    ? formatPace(activity.avgGapSecPerKm, unitSystem)
    : '--';
  const eleStr = `+${formatElevation(activity.elevationGainMeters, unitSystem)}`;
  const hrStr = activity.avgHr ? `${activity.avgHr} bpm` : '--';
  const titleStr = escapeXml(activity.title || 'openRunner Run');
  const dateStr = escapeXml(activity.startedAt.slice(0, 10));

  const routeOffsetX = 50;
  const routeOffsetY = variant === 'dark_card' ? 140 : 40;

  if (variant === 'transparent_sticker') {
    const stroke =
      stickerPalette === 'white_orange'
        ? '#FF5A1F'
        : stickerPalette === 'pure_white'
          ? '#FFFFFF'
          : '#090D16';
    const textPrimary = stickerPalette === 'obsidian' ? '#090D16' : '#FFFFFF';
    const textMuted =
      stickerPalette === 'obsidian' ? 'rgba(9,13,22,0.72)' : 'rgba(255,255,255,0.78)';
    const glow =
      stickerPalette === 'white_orange'
        ? 'rgba(255,90,31,0.38)'
        : stickerPalette === 'pure_white'
          ? 'rgba(255,255,255,0.28)'
          : 'rgba(9,13,22,0.18)';

    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
      `  <g transform="translate(${routeOffsetX}, ${routeOffsetY})">`,
      projected
        ? `    <polyline points="${projected.polylinePoints}" fill="none" stroke="${glow}" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" />`
        : '',
      projected
        ? `    <polyline points="${projected.polylinePoints}" fill="none" stroke="${stroke}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />`
        : '',
      `  </g>`,
      `  <text x="320" y="395" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="56" font-weight="800" fill="${textPrimary}">${escapeXml(distStr)}</text>`,
      `  <text x="320" y="444" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="26" font-weight="700" fill="${textPrimary}">${escapeXml(paceStr)}  ·  ${escapeXml(durStr)}${activity.avgHr ? `  ·  ${escapeXml(hrStr)}` : ''}</text>`,
      `  <text x="320" y="495" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="700" letter-spacing="3" fill="${textMuted}">OPENRUNNER</text>`,
      `</svg>`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <defs>`,
    `    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">`,
    `      <stop offset="0%" stop-color="#070B14" />`,
    `      <stop offset="100%" stop-color="#111A2E" />`,
    `    </linearGradient>`,
    `  </defs>`,
    `  <rect width="${width}" height="${height}" rx="28" fill="url(#bg)" />`,
    `  <rect x="0" y="0" width="${width}" height="8" rx="4" fill="#FF5A1F" />`,
    `  <text x="44" y="68" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="700" fill="#94A3B8">${dateStr}</text>`,
    `  <text x="44" y="106" font-family="system-ui, -apple-system, sans-serif" font-size="28" font-weight="800" fill="#F8FAFC">${titleStr}</text>`,
    matchedPr
      ? `  <rect x="448" y="44" width="148" height="34" rx="17" fill="rgba(16,185,129,0.22)" stroke="#10B981" /><text x="522" y="66" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="700" fill="#34D399">PR · ${escapeXml(matchedPr.distanceCategory)}</text>`
      : '',
    `  <rect x="40" y="132" width="560" height="316" rx="20" fill="#0B1220" stroke="#1E2B42" />`,
    `  <g transform="translate(${routeOffsetX}, ${routeOffsetY})">`,
    projected
      ? `    <polyline points="${projected.polylinePoints}" fill="none" stroke="rgba(255,90,31,0.34)" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" />`
      : '',
    projected
      ? `    <polyline points="${projected.polylinePoints}" fill="none" stroke="#FF5A1F" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" />`
      : '',
    `  </g>`,
    `  <text x="44" y="514" font-family="system-ui, sans-serif" font-size="14" font-weight="700" fill="#94A3B8">DISTANCE</text>`,
    `  <text x="44" y="562" font-family="system-ui, sans-serif" font-size="44" font-weight="800" fill="#F8FAFC">${escapeXml(distStr)}</text>`,
    `  <text x="340" y="514" font-family="system-ui, sans-serif" font-size="14" font-weight="700" fill="#94A3B8">AVG PACE</text>`,
    `  <text x="340" y="562" font-family="ui-monospace, Menlo, monospace" font-size="40" font-weight="800" fill="#FF7A47">${escapeXml(paceStr)}</text>`,
    `  <text x="44" y="626" font-family="system-ui, sans-serif" font-size="14" font-weight="700" fill="#94A3B8">MOVING TIME</text>`,
    `  <text x="44" y="662" font-family="ui-monospace, Menlo, monospace" font-size="26" font-weight="700" fill="#F8FAFC">${escapeXml(durStr)}</text>`,
    `  <text x="240" y="626" font-family="system-ui, sans-serif" font-size="14" font-weight="700" fill="#94A3B8">GAP</text>`,
    `  <text x="240" y="662" font-family="ui-monospace, Menlo, monospace" font-size="26" font-weight="700" fill="#34D399">${escapeXml(gapStr)}</text>`,
    `  <text x="440" y="626" font-family="system-ui, sans-serif" font-size="14" font-weight="700" fill="#94A3B8">AVG HR / ELEV</text>`,
    `  <text x="440" y="662" font-family="ui-monospace, Menlo, monospace" font-size="22" font-weight="700" fill="#F8FAFC">${escapeXml(hrStr)} · ${escapeXml(eleStr)}</text>`,
    `  <line x1="44" y1="716" x2="596" y2="716" stroke="#23314A" stroke-width="1" />`,
    `  <text x="44" y="756" font-family="system-ui, sans-serif" font-size="18" font-weight="800" fill="#FF5A1F">openRunner</text>`,
    `  <text x="596" y="756" text-anchor="end" font-family="system-ui, sans-serif" font-size="14" font-weight="600" fill="#64748B">${escapeXml(shoe ? shoe.name : 'Local-First Running Telemetry')}</text>`,
    `</svg>`,
  ]
    .filter(Boolean)
    .join('\n');
}

function CheckerboardBackdrop({ width, height }: { width: number; height: number }) {
  const cell = 14;
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const rects: React.ReactElement[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if ((r + c) % 2 === 0) {
        rects.push(
          <Rect
            key={`cb-${r}-${c}`}
            x={c * cell}
            y={r * cell}
            width={cell}
            height={cell}
            fill="rgba(148, 163, 184, 0.16)"
          />,
        );
      }
    }
  }
  return (
    <Svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid slice"
      style={StyleSheet.absoluteFill}
    >
      <Rect width={width} height={height} fill="#1E293B" />
      {rects}
    </Svg>
  );
}

export function ShareRunCardModal({
  visible,
  activity,
  onClose,
}: ShareRunCardModalProps): React.ReactElement | null {
  const { prs, shoes, unitSystem, locale, theme, t } = useApp();
  const [variant, setVariant] = useState<CardVariant>('dark_card');
  const [stickerPalette, setStickerPalette] = useState<StickerPalette>('white_orange');
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);

  const matchedPr = useMemo(
    () => (activity ? prs.find((p) => p.activityId === activity.id) : undefined),
    [prs, activity],
  );
  const shoe = useMemo(
    () => (activity?.shoeId ? shoes.find((s) => s.id === activity.shoeId) : undefined),
    [shoes, activity?.shoeId],
  );

  if (!activity) return null;

  const baseName = `${activity.startedAt.slice(0, 10)}-${sanitizeFilenameSegment(
    activity.title || 'run',
  )}`;

  const showNotice = (msg: string) => {
    setStatusFeedback(msg);
    setTimeout(() => setStatusFeedback(null), 2800);
  };

  const handleExportSvg = async () => {
    const svg = buildStandaloneSvg({
      activity,
      variant,
      stickerPalette,
      unitSystem,
      matchedPr,
      shoe,
    });
    const suffix = variant === 'transparent_sticker' ? 'sticker' : 'card';
    const res = await exportOrShareTextFile({
      filename: `openrunner-${baseName}-${suffix}.svg`,
      content: svg,
      mimeType: 'image/svg+xml',
      dialogTitle: t('stats.shareCardTitle'),
    });
    showNotice(
      res.method === 'download'
        ? locale === 'zh-CN'
          ? `已下载矢量文件 ${res.filename}`
          : `Downloaded ${res.filename}`
        : res.method === 'share'
          ? locale === 'zh-CN'
            ? '已打开系统分享面板'
            : 'Opened native share sheet'
          : t('common.copied'),
    );
  };

  const handleExportGpx = async () => {
    const gpx = serializeActivityToGpx(activity);
    const res = await exportOrShareTextFile({
      filename: `openrunner-${baseName}.gpx`,
      content: gpx,
      mimeType: 'application/gpx+xml',
      dialogTitle: t('stats.exportGpx'),
    });
    showNotice(
      res.method === 'download'
        ? `Downloaded ${res.filename}`
        : res.method === 'share'
          ? 'Shared GPX 1.1'
          : t('common.copied'),
    );
  };

  const handleExportJson = async () => {
    const payload = JSON.stringify(
      {
        app: 'openRunner',
        exportedAt: new Date().toISOString(),
        activity: {
          ...activity,
          trackpointsCount: activity.trackpoints?.length ?? 0,
          trackpoints: undefined,
        },
      },
      null,
      2,
    );
    const res = await exportOrShareTextFile({
      filename: `openrunner-${baseName}.json`,
      content: payload,
      mimeType: 'application/json',
      dialogTitle: 'Export Run JSON',
    });
    showNotice(
      res.method === 'download'
        ? `Downloaded ${res.filename}`
        : res.method === 'share'
          ? 'Shared JSON'
          : t('common.copied'),
    );
  };

  const handleCopySummary = async () => {
    const lines = [
      `🏃 ${activity.title || 'openRunner Run'} (${activity.startedAt.slice(0, 10)})`,
      `${t('common.distance')}: ${formatDistance(activity.distanceMeters, unitSystem, 2)}`,
      `${t('common.pace')}: ${formatPace(activity.avgPaceSecPerKm, unitSystem)}${
        activity.avgGapSecPerKm
          ? ` (GAP ${formatPace(activity.avgGapSecPerKm, unitSystem)})`
          : ''
      }`,
      `${t('common.duration')}: ${formatDuration(activity.movingSec || activity.elapsedSec)}`,
      activity.avgHr ? `${t('common.heartRate')}: ${activity.avgHr} bpm (Max ${activity.maxHr ?? '--'})` : null,
      `${t('common.elevation')}: +${formatElevation(activity.elevationGainMeters, unitSystem)}`,
      matchedPr ? `🏆 PR: ${matchedPr.distanceCategory}` : null,
      '— Recorded offline with openRunner',
    ].filter(Boolean);
    await copyTextToClipboard(lines.join('\n'));
    showNotice(t('common.copied'));
  };

  const stickerStroke =
    stickerPalette === 'white_orange'
      ? '#FF5A1F'
      : stickerPalette === 'pure_white'
        ? '#FFFFFF'
        : '#090D16';
  const stickerGlow =
    stickerPalette === 'white_orange'
      ? 'rgba(255,90,31,0.40)'
      : stickerPalette === 'pure_white'
        ? 'rgba(255,255,255,0.28)'
        : 'rgba(9,13,22,0.16)';
  const stickerText = stickerPalette === 'obsidian' ? '#090D16' : '#FFFFFF';
  const stickerSubText =
    stickerPalette === 'obsidian' ? 'rgba(9,13,22,0.75)' : 'rgba(255,255,255,0.82)';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: theme.colors.overlay }]}>
        <View
          style={[
            styles.sheet,
            theme.shadows.elevated,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.borderStrong,
              borderRadius: theme.radius.xl,
            },
          ]}
        >
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={[theme.typography.h2, { color: theme.colors.textPrimary }]}>
                {t('stats.shareCardTitle')}
              </Text>
              <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                {t('stats.shareCardDesc')}
              </Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={22} color={theme.colors.textSecondary} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body}>
            {/* Mode Toggle: Dark Telemetry Card vs Transparent Sticker */}
            <View
              style={[
                styles.segmentBar,
                { backgroundColor: theme.colors.surfaceMuted, borderColor: theme.colors.border },
              ]}
            >
              <Pressable
                onPress={() => setVariant('dark_card')}
                style={[
                  styles.segmentBtn,
                  variant === 'dark_card' && {
                    backgroundColor: theme.colors.surfaceElevated,
                    borderColor: theme.colors.borderStrong,
                  },
                ]}
              >
                <Ionicons
                  name="card-outline"
                  size={15}
                  color={variant === 'dark_card' ? theme.colors.accentText : theme.colors.textMuted}
                />
                <Text
                  style={[
                    theme.typography.captionStrong,
                    {
                      color:
                        variant === 'dark_card' ? theme.colors.textPrimary : theme.colors.textMuted,
                    },
                  ]}
                >
                  {t('stats.shareFullCard')}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setVariant('transparent_sticker')}
                style={[
                  styles.segmentBtn,
                  variant === 'transparent_sticker' && {
                    backgroundColor: theme.colors.surfaceElevated,
                    borderColor: theme.colors.borderStrong,
                  },
                ]}
              >
                <Ionicons
                  name="layers-outline"
                  size={15}
                  color={
                    variant === 'transparent_sticker'
                      ? theme.colors.accentText
                      : theme.colors.textMuted
                  }
                />
                <Text
                  style={[
                    theme.typography.captionStrong,
                    {
                      color:
                        variant === 'transparent_sticker'
                          ? theme.colors.textPrimary
                          : theme.colors.textMuted,
                    },
                  ]}
                >
                  {t('stats.shareTransparentSticker')}
                </Text>
              </Pressable>
            </View>

            {/* Preview Canvas */}
            {variant === 'dark_card' ? (
              <View style={styles.darkTelemetryCard}>
                <View style={styles.cardAccentStrip} />
                <View style={styles.cardTopMeta}>
                  <View style={{ flex: 1 }}>
                    <Text style={[theme.typography.micro, { color: '#94A3B8' }]}>
                      {formatShortDate(activity.startedAt, locale)}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[theme.typography.h2, { color: '#F8FAFC', marginTop: 2 }]}
                    >
                      {activity.title || 'openRunner Run'}
                    </Text>
                  </View>
                  {matchedPr && (
                    <View style={styles.prMedalPill}>
                      <Ionicons name="trophy" size={12} color="#34D399" />
                      <Text style={[theme.typography.micro, { color: '#34D399' }]}>
                        PR · {matchedPr.distanceCategory}
                      </Text>
                    </View>
                  )}
                </View>

                <View style={styles.darkRouteCanvas}>
                  <RouteSvg
                    trackpoints={activity.trackpoints}
                    width={290}
                    height={146}
                    padding={14}
                    strokeWidth={3.2}
                    strokeColor="#FF5A1F"
                    glowColor="rgba(255,90,31,0.34)"
                    showGrid
                  />
                </View>

                {/* Hero Metrics */}
                <View style={styles.heroStatsRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={[theme.typography.micro, { color: '#94A3B8' }]}>
                      {t('common.distance').toUpperCase()}
                    </Text>
                    <Text
                      style={[
                        theme.typography.h1,
                        { color: '#F8FAFC', fontVariant: ['tabular-nums'] },
                      ]}
                    >
                      {formatDistance(activity.distanceMeters, unitSystem, 2)}
                    </Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[theme.typography.micro, { color: '#94A3B8' }]}>
                      {t('run.avgPace').toUpperCase()}
                    </Text>
                    <Text
                      style={[
                        theme.typography.h1,
                        { color: '#FF7A47', fontVariant: ['tabular-nums'] },
                      ]}
                    >
                      {formatPace(activity.avgPaceSecPerKm, unitSystem)}
                    </Text>
                  </View>
                </View>

                {/* Secondary Chips */}
                <View style={styles.subTelemetryRow}>
                  <View style={styles.subStatChip}>
                    <Text style={[theme.typography.micro, { color: '#64748B' }]}>TIME</Text>
                    <Text style={[theme.typography.monoStrong, { color: '#F8FAFC' }]}>
                      {formatDuration(activity.movingSec || activity.elapsedSec)}
                    </Text>
                  </View>
                  <View style={styles.subStatChip}>
                    <Text style={[theme.typography.micro, { color: '#64748B' }]}>GAP</Text>
                    <Text style={[theme.typography.monoStrong, { color: '#34D399' }]}>
                      {activity.avgGapSecPerKm
                        ? formatPace(activity.avgGapSecPerKm, unitSystem, false)
                        : '--'}
                    </Text>
                  </View>
                  <View style={styles.subStatChip}>
                    <Text style={[theme.typography.micro, { color: '#64748B' }]}>HR</Text>
                    <Text style={[theme.typography.monoStrong, { color: '#F87171' }]}>
                      {activity.avgHr ? `${activity.avgHr}` : '--'}
                    </Text>
                  </View>
                  <View style={styles.subStatChip}>
                    <Text style={[theme.typography.micro, { color: '#64748B' }]}>ELEV</Text>
                    <Text style={[theme.typography.monoStrong, { color: '#7DD3FC' }]}>
                      +{formatElevation(activity.elevationGainMeters, unitSystem)}
                    </Text>
                  </View>
                </View>

                {/* Watermark Footer */}
                <View style={styles.cardFooter}>
                  <Text style={[theme.typography.bodyStrong, { color: '#FF5A1F' }]}>
                    openRunner
                  </Text>
                  <Text numberOfLines={1} style={[theme.typography.micro, { color: '#64748B' }]}>
                    {shoe ? shoe.name : t('common.tagline')}
                  </Text>
                </View>
              </View>
            ) : (
              <View style={{ gap: 10 }}>
                {/* Transparent Overlay Sticker Checkerboard Preview */}
                <View style={styles.stickerPreviewFrame}>
                  <CheckerboardBackdrop width={340} height={276} />
                  <View style={styles.stickerContent}>
                    <RouteSvg
                      trackpoints={activity.trackpoints}
                      width={260}
                      height={132}
                      padding={12}
                      strokeWidth={3.6}
                      strokeColor={stickerStroke}
                      glowColor={stickerGlow}
                      showMarkers={false}
                    />
                    <Text
                      style={[
                        theme.typography.display,
                        { color: stickerText, fontVariant: ['tabular-nums'] },
                      ]}
                    >
                      {formatDistance(activity.distanceMeters, unitSystem, 2)}
                    </Text>
                    <Text
                      style={[
                        theme.typography.monoStrong,
                        { color: stickerSubText },
                      ]}
                    >
                      {formatPace(activity.avgPaceSecPerKm, unitSystem)} ·{' '}
                      {formatDuration(activity.movingSec || activity.elapsedSec)}
                      {activity.avgHr ? ` · ${activity.avgHr} bpm` : ''}
                    </Text>
                    <Text
                      style={[
                        theme.typography.label,
                        { color: stickerSubText, letterSpacing: 2.2, marginTop: 4 },
                      ]}
                    >
                      OPENRUNNER
                    </Text>
                  </View>
                </View>

                {/* Sticker Ink Palette Picker */}
                <View style={styles.paletteRow}>
                  {(
                    [
                      { id: 'white_orange', label: locale === 'zh-CN' ? '白字橙轨' : 'White + Orange' },
                      { id: 'pure_white', label: locale === 'zh-CN' ? '纯白贴纸' : 'Pure White' },
                      { id: 'obsidian', label: locale === 'zh-CN' ? '深黑（亮底照）' : 'Dark Ink' },
                    ] as const
                  ).map((opt) => {
                    const active = stickerPalette === opt.id;
                    return (
                      <Pressable
                        key={opt.id}
                        onPress={() => setStickerPalette(opt.id)}
                        style={[
                          styles.palettePill,
                          {
                            backgroundColor: active
                              ? theme.colors.accentSoft
                              : theme.colors.surfaceMuted,
                            borderColor: active ? theme.colors.accent : theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            theme.typography.captionStrong,
                            { color: active ? theme.colors.accentText : theme.colors.textSecondary },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Status Toast */}
            {statusFeedback && (
              <View
                style={[
                  styles.feedbackPill,
                  { backgroundColor: theme.colors.emeraldSoft, borderColor: theme.colors.emerald },
                ]}
              >
                <Ionicons name="checkmark-circle" size={16} color={theme.colors.emerald} />
                <Text style={[theme.typography.captionStrong, { color: theme.colors.emerald }]}>
                  {statusFeedback}
                </Text>
              </View>
            )}

            {/* Export & Share Actions */}
            <View style={styles.exportStack}>
              <Pressable
                onPress={() => void handleExportSvg()}
                style={({ pressed }) => [
                  styles.primaryExportBtn,
                  { backgroundColor: pressed ? theme.colors.accentPressed : theme.colors.accent },
                ]}
              >
                <Ionicons name="share-outline" size={18} color="#FFFFFF" />
                <Text style={[theme.typography.bodyStrong, { color: '#FFFFFF' }]}>
                  {variant === 'transparent_sticker'
                    ? locale === 'zh-CN'
                      ? '导出透明矢量贴纸 (.SVG)'
                      : 'Export Transparent Sticker (.SVG)'
                    : locale === 'zh-CN'
                      ? '导出跑步数据卡片 (.SVG)'
                      : 'Export Telemetry Card (.SVG)'}
                </Text>
              </Pressable>

              <View style={styles.secondaryExportsRow}>
                <Pressable
                  onPress={() => void handleExportGpx()}
                  style={[
                    styles.miniExportBtn,
                    { backgroundColor: theme.colors.surfaceElevated, borderColor: theme.colors.borderStrong },
                  ]}
                >
                  <Ionicons name="map-outline" size={15} color={theme.colors.sky} />
                  <Text style={[theme.typography.captionStrong, { color: theme.colors.textPrimary }]}>
                    {t('stats.exportGpx')}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => void handleExportJson()}
                  style={[
                    styles.miniExportBtn,
                    { backgroundColor: theme.colors.surfaceElevated, borderColor: theme.colors.borderStrong },
                  ]}
                >
                  <Ionicons name="code-download-outline" size={15} color={theme.colors.emerald} />
                  <Text style={[theme.typography.captionStrong, { color: theme.colors.textPrimary }]}>
                    JSON
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => void handleCopySummary()}
                  style={[
                    styles.miniExportBtn,
                    { backgroundColor: theme.colors.surfaceElevated, borderColor: theme.colors.borderStrong },
                  ]}
                >
                  <Ionicons name="copy-outline" size={15} color={theme.colors.amber} />
                  <Text style={[theme.typography.captionStrong, { color: theme.colors.textPrimary }]}>
                    {t('common.copy')}
                  </Text>
                </Pressable>
              </View>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: 12,
  },
  sheet: {
    borderWidth: 1,
    maxHeight: '92%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    gap: 10,
  },
  body: {
    padding: 18,
    gap: 14,
  },
  segmentBar: {
    flexDirection: 'row',
    borderRadius: 12,
    borderWidth: 1,
    padding: 3,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  darkTelemetryCard: {
    backgroundColor: '#070B14',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#23314A',
    overflow: 'hidden',
    paddingBottom: 16,
  },
  cardAccentStrip: {
    height: 4,
    backgroundColor: '#FF5A1F',
    width: '100%',
  },
  cardTopMeta: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 14,
    gap: 8,
  },
  prMedalPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 9999,
    backgroundColor: 'rgba(16, 185, 129, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.5)',
  },
  darkRouteCanvas: {
    marginHorizontal: 14,
    marginTop: 12,
    borderRadius: 14,
    backgroundColor: '#0B1220',
    borderWidth: 1,
    borderColor: '#1E2B42',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
  },
  heroStatsRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    marginTop: 14,
    gap: 12,
  },
  subTelemetryRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    marginTop: 12,
    gap: 8,
  },
  subStatChip: {
    flex: 1,
    backgroundColor: '#0F172A',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#1E293B',
    paddingVertical: 7,
    paddingHorizontal: 8,
    gap: 2,
  },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginHorizontal: 16,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#1E2B42',
    gap: 10,
  },
  stickerPreviewFrame: {
    height: 276,
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#33486B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stickerContent: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 16,
  },
  paletteRow: {
    flexDirection: 'row',
    gap: 8,
  },
  palettePill: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  feedbackPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  exportStack: {
    gap: 10,
  },
  primaryExportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    borderRadius: 13,
  },
  secondaryExportsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  miniExportBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 11,
    borderWidth: 1,
  },
});
