import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import Svg, { Line, Rect, Text as SvgText } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import {
  buildRecapSummary,
  escapeXml,
  formatDistance,
  formatDuration,
  formatPace,
  projectStackedRoutes,
  projectSuperimposedRoutes,
  toActivityDayKey,
  type ActivityRecord,
  type RecapPeriodType,
  type RecapPosterTemplate,
  type RecapRhythmBar,
  type RecapRouteOverlayMode,
  type RecapSummary,
  type TrackPoint,
  type UnitSystem,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import { ToggleSwitch } from '../common/ToggleSwitch';
import {
  RECAP_POSTER_PALETTE_LIST,
  RECAP_POSTER_PALETTES,
  RecapHeatmapSvg,
  buildRecapHeatmapSvgInnerMarkup,
  type RecapPosterPaletteId,
} from './RecapHeatmapSvg';
import {
  RecapWorldMapSvg,
  buildRecapWorldMapSvgInnerMarkup,
} from './RecapWorldMapSvg';
import {
  copyTextToClipboard,
  exportOrShareTextFile,
  formatElevation,
  sanitizeFilenameSegment,
} from './statsHelpers';
import {
  capturePosterViewToPng,
  isNativePosterPngExportSupported,
  savePngUriToGallery,
  sharePngUri,
  type PosterCaptureViewNode,
} from '../../services/posterExport';

export interface RecapPosterModalProps {
  visible: boolean;
  initialPeriod?: RecapPeriodType;
  onClose: () => void;
}

const MONTH_ABBR = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

const TEMPLATE_OPTIONS: ReadonlyArray<{
  id: RecapPosterTemplate;
  labelZh: string;
  labelEn: string;
  icon: keyof typeof Ionicons.glyphMap;
}> = [
  { id: 'heatmap_editorial', labelZh: '热力轨迹', labelEn: 'Heatmap', icon: 'flame-outline' },
  { id: 'world_footprint', labelZh: '环球足迹', labelEn: 'Footprint', icon: 'globe-outline' },
  { id: 'milestone_magazine', labelZh: '数据杂志', labelEn: 'Magazine', icon: 'bar-chart-outline' },
  { id: 'minimal_postcard', labelZh: '明信片', labelEn: 'Postcard', icon: 'mail-outline' },
];

function normalizeUiPeriod(raw?: RecapPeriodType): RecapPeriodType {
  if (
    raw === 'week' ||
    raw === 'month' ||
    raw === 'year' ||
    raw === 'block' ||
    raw === 'milestone'
  ) {
    return raw;
  }
  return 'year';
}

function formatRecapMovingTime(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  return formatDuration(safe);
}

function formatHeroDistanceParts(
  meters: number,
  unitSystem: UnitSystem,
): { value: string; unit: string } {
  const raw = unitSystem === 'imperial' ? meters / 1609.344 : meters / 1000;
  const safe = Number.isFinite(raw) ? Math.max(0, raw) : 0;
  const value =
    safe >= 100
      ? Math.round(safe).toLocaleString('en-US')
      : safe.toFixed(1);
  return {
    value,
    unit: unitSystem === 'imperial' ? 'MI' : 'KM',
  };
}

function getHeroMeta(params: {
  summary: RecapSummary;
  period: RecapPeriodType;
  year: number;
  month: number;
  isZh: boolean;
}): { eyebrow: string; headline: string; topTag: string; activitySub: string; compactPeriod: string } {
  const { summary, period, year, month, isZh } = params;
  const monthLabel = MONTH_ABBR[(month - 1) % 12] ?? 'DEC';
  const rangePart = summary.periodRangeLabel.trim();

  if (period === 'year') {
    const yStr = String(summary.year ?? year);
    return {
      eyebrow: isZh ? '年度运动总结' : 'YEAR IN SPORT',
      headline: yStr,
      topTag: `${yStr} · RECAP`,
      activitySub: isZh
        ? `次运动${rangePart ? ` · ${rangePart}` : ''}`
        : `ACTIVITIES${rangePart ? ` · ${rangePart}` : ''}`,
      compactPeriod: yStr,
    };
  }
  if (period === 'month') {
    const m = summary.month ?? month;
    const y = summary.year ?? year;
    const mAbbr = MONTH_ABBR[(m - 1) % 12] ?? monthLabel;
    return {
      eyebrow: isZh ? '月度运动总结' : 'MONTH IN SPORT',
      headline: `${mAbbr} ${y}`,
      topTag: `${y}-${String(m).padStart(2, '0')}`,
      activitySub: isZh
        ? `次运动 · ${summary.activeDays} 活跃日`
        : `ACTIVITIES · ${summary.activeDays} ACTIVE DAYS`,
      compactPeriod: `${y}-${String(m).padStart(2, '0')}`,
    };
  }
  if (period === 'week') {
    const compactWeekRange = (rangePart || summary.startDate.slice(5))
      .replace(/\s*[—–-]\s*/g, '–')
      .trim();
    return {
      eyebrow: isZh ? '本周运动回顾' : 'WEEKLY RECAP',
      headline: compactWeekRange,
      topTag: `${summary.startDate.slice(5)} → ${summary.endDate.slice(5)}`,
      activitySub: isZh
        ? `次运动 · ${summary.activeDays} 活跃日`
        : `ACTIVITIES · ${summary.activeDays} ACTIVE DAYS`,
      compactPeriod: compactWeekRange,
    };
  }
  if (period === 'block') {
    const compactRange = (rangePart || summary.startDate.slice(5))
      .replace(/\s*[—–-]\s*/g, '–')
      .trim();
    return {
      eyebrow: isZh ? '周期训练回顾' : 'TRAINING BLOCK',
      headline: compactRange,
      topTag: isZh ? '周期总结' : 'BLOCK',
      activitySub: isZh
        ? `次运动 · ${summary.activeDays} 活跃日`
        : `ACTIVITIES · ${summary.activeDays} ACTIVE DAYS`,
      compactPeriod: compactRange,
    };
  }

  // milestone / all-time
  const kmRounded = Math.round(summary.totalDistanceMeters / 1000);
  return {
    eyebrow: isZh ? '生涯里程碑' : 'ALL-TIME MILESTONE',
    headline: kmRounded >= 1000 ? `${kmRounded.toLocaleString('en-US')} KM` : `${kmRounded} KM`,
    topTag: rangePart || (isZh ? '全部记录' : 'ALL-TIME'),
    activitySub: isZh
      ? `次运动 · ${summary.streakWeeks} 周连跑`
      : `ACTIVITIES · ${summary.streakWeeks} WK STREAK`,
    compactPeriod: rangePart || (isZh ? '全部' : 'ALL-TIME'),
  };
}

function getFootprintSummaryText(summary: RecapSummary, isZh: boolean): {
  headline: string;
  subline: string;
} {
  const cCount = summary.distinctCountryCount;
  const cityCount = summary.distinctCityCount;
  if (cityCount === 0) {
    return {
      headline: isZh ? '0 座城市' : '0 CITIES',
      subline: isZh ? '完成户外 GPS 跑步点亮地图' : 'Log an outdoor GPS run to pin the map',
    };
  }
  if (isZh) {
    const headline = `${Math.max(1, cCount)} 个国家 · ${cityCount} 座城市`;
    const names =
      cCount >= 2
        ? summary.countriesZh.slice(0, 4).join(' · ')
        : summary.locations
            .slice(0, 3)
            .map((l) => l.cityZh)
            .join(' · ');
    return { headline, subline: names };
  }
  const countryWord = cCount === 1 ? 'COUNTRY' : 'COUNTRIES';
  const cityWord = cityCount === 1 ? 'CITY' : 'CITIES';
  const headline = `${Math.max(1, cCount)} ${countryWord} · ${cityCount} ${cityWord}`;
  const names =
    cCount >= 2
      ? summary.countriesEn.slice(0, 4).join(' · ')
      : summary.locations
          .slice(0, 3)
          .map((l) => l.cityEn)
          .join(' · ');
  return { headline, subline: names };
}

function formatCompactRhythmLabel(raw: string, totalBars: number): string {
  if (totalBars >= 10) {
    if (raw.endsWith('月')) {
      return raw.replace('月', '');
    }
    return raw.slice(0, 1);
  }
  if (totalBars >= 7 && raw.startsWith('周')) {
    return raw.slice(1);
  }
  return raw;
}

function wrapNoteLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const hasCjk = /[\u4e00-\u9fff]/.test(clean);

  if (hasCjk) {
    const out: string[] = [];
    let cursor = 0;
    while (cursor < clean.length && out.length < maxLines) {
      const end = Math.min(clean.length, cursor + maxCharsPerLine);
      if (out.length === maxLines - 1 && end < clean.length) {
        out.push(`${clean.slice(cursor, Math.max(cursor + 1, end - 1))}…`);
      } else {
        out.push(clean.slice(cursor, end));
      }
      cursor = end;
    }
    return out;
  }

  const words = clean.split(' ');
  const out: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) out.push(current);
      if (out.length >= maxLines - 1) {
        const remaining =
          word.length > maxCharsPerLine ? `${word.slice(0, maxCharsPerLine - 1)}…` : word;
        current = remaining;
        break;
      }
      current = word;
    }
  }
  if (current && out.length < maxLines) {
    out.push(current);
  }
  return out;
}

function filterActivitiesForSummary(
  activities: ReadonlyArray<ActivityRecord>,
  summary: RecapSummary,
): ActivityRecord[] {
  const start = summary.startDate;
  const end = summary.endDate;
  if (!start || !end) return activities.slice();
  return activities.filter((a) => {
    const d = toActivityDayKey(a.startedAt);
    return d >= start && d <= end;
  });
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

interface RhythmBarLayoutItem {
  x: number;
  y: number;
  w: number;
  h: number;
  labelX: number;
  label: string;
  isPeak: boolean;
  hasVolume: boolean;
  distanceKm: number;
}

function computeRhythmBarLayout(
  bars: ReadonlyArray<RecapRhythmBar>,
  width: number,
  height: number,
  strokeScale: number,
): {
  items: RhythmBarLayoutItem[];
  baselineY: number;
  labelY: number;
  peakLabelText: string;
  peakItem: RhythmBarLayoutItem | null;
} {
  const safeBars = bars.length > 0 ? bars : [{ label: '—', distanceKm: 0, runCount: 0 }];
  const topPad = 14 * strokeScale;
  const bottomLabelSpace = 16 * strokeScale;
  const baselineY = round1(height - bottomLabelSpace);
  const maxBarH = Math.max(12, baselineY - topPad);
  const maxKm = Math.max(...safeBars.map((b) => Math.max(0, b.distanceKm)), 0);

  const count = safeBars.length;
  const gap = count >= 10 ? 4 * strokeScale : 7 * strokeScale;
  const slotW = (width - gap * Math.max(0, count - 1)) / Math.max(1, count);
  const barW = Math.max(4 * strokeScale, Math.min(slotW * 0.76, 22 * strokeScale));

  let peakIdx = -1;
  if (maxKm > 0) {
    peakIdx = safeBars.findIndex((b) => b.distanceKm === maxKm);
  }

  const items: RhythmBarLayoutItem[] = safeBars.map((bar, idx) => {
    const slotX = idx * (slotW + gap);
    const x = round1(slotX + (slotW - barW) / 2);
    const hasVolume = bar.distanceKm > 0 && maxKm > 0;
    const h = hasVolume
      ? round1(Math.max(4 * strokeScale, (bar.distanceKm / maxKm) * maxBarH))
      : round1(2 * strokeScale);
    const y = round1(baselineY - h);
    return {
      x,
      y,
      w: round1(barW),
      h,
      labelX: round1(slotX + slotW / 2),
      label: formatCompactRhythmLabel(bar.label, count),
      isPeak: idx === peakIdx,
      hasVolume,
      distanceKm: bar.distanceKm,
    };
  });

  const peakItem = peakIdx >= 0 ? items[peakIdx] ?? null : null;
  const peakLabelText = peakItem
    ? peakItem.distanceKm >= 10
      ? `${Math.round(peakItem.distanceKm)}`
      : peakItem.distanceKm.toFixed(1)
    : '';

  return {
    items,
    baselineY,
    labelY: round1(height - 3 * strokeScale),
    peakLabelText,
    peakItem,
  };
}

function buildRhythmBarsSvgInnerMarkup(params: {
  bars: ReadonlyArray<RecapRhythmBar>;
  paletteId: RecapPosterPaletteId;
  width: number;
  height: number;
  strokeScale?: number;
}): string {
  const { bars, paletteId, width, height, strokeScale = 1 } = params;
  const palette = RECAP_POSTER_PALETTES[paletteId];
  const layout = computeRhythmBarLayout(bars, width, height, strokeScale);
  const lines: string[] = [
    `<line x1="0" y1="${layout.baselineY}" x2="${width}" y2="${layout.baselineY}" stroke="${palette.hairline}" stroke-width="${round1(1 * strokeScale)}" />`,
  ];

  const rx = round1(2.5 * strokeScale);
  const labelFontSize = round1(8.2 * strokeScale);

  for (const item of layout.items) {
    const fill = item.isPeak
      ? palette.accent
      : item.hasVolume
        ? palette.ink
        : palette.hairline;
    const fillOpacity = item.isPeak ? 1 : item.hasVolume ? 0.34 : 0.7;
    lines.push(
      `<rect x="${item.x}" y="${item.y}" width="${item.w}" height="${item.h}" rx="${item.hasVolume ? rx : 1}" fill="${fill}" fill-opacity="${fillOpacity}" />`,
      `<text x="${item.labelX}" y="${layout.labelY}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="${labelFontSize}" font-weight="${item.isPeak ? '700' : '600'}" fill="${item.isPeak ? palette.accent : palette.muted}">${escapeXml(item.label)}</text>`,
    );
  }

  if (layout.peakItem && layout.peakLabelText) {
    lines.push(
      `<text x="${layout.peakItem.labelX}" y="${round1(Math.max(8 * strokeScale, layout.peakItem.y - 4 * strokeScale))}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="${round1(8.5 * strokeScale)}" font-weight="700" fill="${palette.accent}">${escapeXml(layout.peakLabelText)}</text>`,
    );
  }

  return lines.join('\n');
}

function RhythmBarsSvg({
  bars,
  paletteId,
  width,
  height,
}: {
  bars: ReadonlyArray<RecapRhythmBar>;
  paletteId: RecapPosterPaletteId;
  width: number;
  height: number;
}): React.ReactElement {
  const palette = RECAP_POSTER_PALETTES[paletteId];
  const layout = useMemo(
    () => computeRhythmBarLayout(bars, width, height, 1),
    [bars, width, height],
  );

  return (
    <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <Line
        x1={0}
        y1={layout.baselineY}
        x2={width}
        y2={layout.baselineY}
        stroke={palette.hairline}
        strokeWidth={1}
      />
      {layout.items.map((item, idx) => (
        <React.Fragment key={`rb-${idx}`}>
          <Rect
            x={item.x}
            y={item.y}
            width={item.w}
            height={item.h}
            rx={item.hasVolume ? 2.5 : 1}
            fill={item.isPeak ? palette.accent : item.hasVolume ? palette.ink : palette.hairline}
            fillOpacity={item.isPeak ? 1 : item.hasVolume ? 0.34 : 0.7}
          />
          <SvgText
            x={item.labelX}
            y={layout.labelY}
            textAnchor="middle"
            fontSize={8}
            fontWeight={item.isPeak ? '700' : '600'}
            fill={item.isPeak ? palette.accent : palette.muted}
          >
            {item.label}
          </SvgText>
        </React.Fragment>
      ))}
      {layout.peakItem && layout.peakLabelText ? (
        <SvgText
          x={layout.peakItem.labelX}
          y={Math.max(8, layout.peakItem.y - 4)}
          textAnchor="middle"
          fontSize={8.5}
          fontWeight="700"
          fill={palette.accent}
        >
          {layout.peakLabelText}
        </SvgText>
      ) : null}
    </Svg>
  );
}

/**
 * Builds a complete 540×960 vector SVG poster string (rasterized at 2× = 1080×1920 PNG on Web)
 * with full 1:1 visual parity across all 4 poster templates, both route overlay modes,
 * the offline world pin map, and rhythm bar charts.
 */
export function buildRecapPosterSvgString(params: {
  summary: RecapSummary;
  period: RecapPeriodType;
  year: number;
  month: number;
  template: RecapPosterTemplate;
  overlayMode: RecapRouteOverlayMode;
  paletteId: RecapPosterPaletteId;
  unitSystem: UnitSystem;
  isZh: boolean;
  showReflection: boolean;
  reflectionText: string;
  activities: ReadonlyArray<ActivityRecord>;
}): string {
  const {
    summary,
    period,
    year,
    month,
    template,
    overlayMode,
    paletteId,
    unitSystem,
    isZh,
    showReflection,
    reflectionText,
    activities,
  } = params;

  const palette = RECAP_POSTER_PALETTES[paletteId];
  const W = 540;
  const H = 960;
  const padX = 36;
  const hero = getHeroMeta({ summary, period, year, month, isZh });
  const distStr = formatDistance(summary.totalDistanceMeters, unitSystem, 1);
  const timeStr = formatRecapMovingTime(summary.totalMovingSec);
  const elevStr = `+${formatElevation(summary.totalElevationGainMeters, unitSystem)}`;
  const periodActivities = filterActivitiesForSummary(activities, summary);
  const trimmedNote = reflectionText.trim();
  const topPr = summary.prHighlights[0];

  const baseOpen = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `  <rect width="${W}" height="${H}" rx="28" fill="${palette.bg}" />`,
    `  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="27.5" fill="none" stroke="${palette.hairline}" stroke-width="1" />`,
  ];

  // ---------------------------------------------------------------------------
  // Template 4: Minimal Postcard
  // ---------------------------------------------------------------------------
  if (template === 'minimal_postcard') {
    const framePad = 28;
    const innerX = framePad;
    const innerY = framePad;
    const innerW = W - framePad * 2;
    const innerH = H - framePad * 2;
    const artW = 312;
    const artH = 270;
    const artX = Math.round((W - artW) / 2);
    const artY = 128;

    const useMiniWorldMap =
      summary.distinctCountryCount >= 2 && overlayMode === 'geo_actual';
    const artworkMarkup = useMiniWorldMap
      ? buildRecapWorldMapSvgInnerMarkup({
          locations: summary.locations,
          paletteId,
          viewBoxWidth: artW,
          viewBoxHeight: artH,
          unitSystem,
          isZh,
          compact: true,
          showFrameGuides: true,
          strokeScale: 1.45,
          clipId: 'postcard-world-clip',
        })
      : buildRecapHeatmapSvgInnerMarkup({
          routes:
            overlayMode === 'shape_stack'
              ? projectStackedRoutes(periodActivities, artW, artH, 18)
              : projectSuperimposedRoutes(periodActivities, artW, artH, 18),
          paletteId,
          viewBoxWidth: artW,
          viewBoxHeight: artH,
          totalDistanceMeters: summary.totalDistanceMeters,
          activityCount: summary.totalActivities,
          isZh,
          showFrameGuides: false,
          overlayMode,
          compact: true,
          strokeScale: 1.45,
        });

    const quoteSource =
      showReflection && trimmedNote.length > 0
        ? trimmedNote
        : summary.suggestedCaption;
    const quoteLines = wrapNoteLines(
      quoteSource,
      /[\u4e00-\u9fff]/.test(quoteSource) ? 18 : 34,
      4,
    );
    const quoteStartY = 508;
    const quoteLineStep = 34;

    const footerMeta = `openRunner · ${hero.compactPeriod} · ${distStr} · ${summary.totalActivities}${isZh ? '次' : ' runs'}`;
    const geoSub =
      summary.distinctCityCount > 0
        ? getFootprintSummaryText(summary, isZh).headline
        : hero.eyebrow;

    return [
      ...baseOpen,
      // Gallery matte frame
      `  <rect x="${innerX}" y="${innerY}" width="${innerW}" height="${innerH}" rx="18" fill="${palette.bgElevated}" fill-opacity="${palette.isLight ? 0.36 : 0.32}" stroke="${palette.hairline}" stroke-width="1" />`,
      // Postmark top header
      `  <text x="${innerX + 28}" y="${innerY + 42}" font-family="ui-monospace, Menlo, monospace" font-size="11.5" font-weight="700" letter-spacing="1.8" fill="${palette.muted}">${escapeXml(hero.eyebrow)}</text>`,
      `  <text x="${innerX + innerW - 28}" y="${innerY + 42}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="11.5" font-weight="600" letter-spacing="1.2" fill="${palette.subtle}">${escapeXml(hero.topTag)}</text>`,
      `  <line x1="${innerX + 28}" y1="${innerY + 58}" x2="${innerX + innerW - 28}" y2="${innerY + 58}" stroke="${palette.hairline}" stroke-width="1" />`,
      // Centered artwork emblem
      `  <g transform="translate(${artX}, ${artY})">`,
      artworkMarkup,
      `  </g>`,
      // Delicate accent divider rule
      `  <rect x="${Math.round(W / 2 - 22)}" y="446" width="44" height="3" rx="1.5" fill="${palette.accent}" />`,
      // Prominent reflection quote hero
      ...quoteLines.map(
        (ln, i) =>
          `  <text x="${W / 2}" y="${quoteStartY + i * quoteLineStep}" text-anchor="middle" font-family="Georgia, 'Songti SC', 'Noto Serif SC', serif" font-size="22" font-weight="600" fill="${palette.ink}">${escapeXml(ln)}</text>`,
      ),
      // Subtle geographic / period caption below quote
      `  <text x="${W / 2}" y="${quoteStartY + Math.max(1, quoteLines.length) * quoteLineStep + 26}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="12" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${escapeXml(geoSub)}</text>`,
      // Clean single-line Swiss footer
      `  <line x1="${innerX + 28}" y1="${innerY + innerH - 64}" x2="${innerX + innerW - 28}" y2="${innerY + innerH - 64}" stroke="${palette.hairline}" stroke-width="1" />`,
      `  <text x="${W / 2}" y="${innerY + innerH - 30}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="12.5" font-weight="600" letter-spacing="0.8" fill="${palette.muted}">${escapeXml(footerMeta)}</text>`,
      `</svg>`,
    ].join('\n');
  }

  // Shared top editorial header bar for Templates 1, 2, 3
  const topTagRight =
    template === 'world_footprint'
      ? isZh
        ? `${hero.compactPeriod} · 环球足迹`
        : `${hero.compactPeriod} · FOOTPRINT`
      : template === 'milestone_magazine'
        ? isZh
          ? `VOL · ${hero.compactPeriod}`
          : `ISSUE · ${hero.compactPeriod}`
        : overlayMode === 'shape_stack'
          ? isZh
            ? `${hero.topTag} · 形态叠加`
            : `${hero.topTag} · STACKED`
          : hero.topTag;

  const headerXml = [
    `  <rect x="${padX}" y="38" width="8" height="8" rx="2" fill="${palette.accent}" />`,
    `  <text x="${padX + 16}" y="47" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="800" letter-spacing="0.4" fill="${palette.ink}">openRunner</text>`,
    `  <text x="${W - padX}" y="46" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="11.5" font-weight="600" letter-spacing="1.2" fill="${palette.muted}">${escapeXml(topTagRight)}</text>`,
    `  <line x1="${padX}" y1="64" x2="${W - padX}" y2="64" stroke="${palette.hairline}" stroke-width="1" />`,
  ];

  // ---------------------------------------------------------------------------
  // Template 2: World Footprint
  // ---------------------------------------------------------------------------
  if (template === 'world_footprint') {
    const mapX = 28;
    const mapY = 82;
    const mapW = W - mapX * 2;
    const noteLines =
      showReflection && trimmedNote.length > 0
        ? wrapNoteLines(trimmedNote, /[\u4e00-\u9fff]/.test(trimmedNote) ? 24 : 44, 2)
        : [];
    const mapH = noteLines.length > 0 ? 452 : 522;
    const worldMarkup = buildRecapWorldMapSvgInnerMarkup({
      locations: summary.locations,
      paletteId,
      viewBoxWidth: mapW,
      viewBoxHeight: mapH,
      unitSystem,
      isZh,
      compact: false,
      showFrameGuides: true,
      strokeScale: 1.55,
      clipId: 'export-world-map-clip',
    });

    const noteY = mapY + mapH + 14;
    const noteH = noteLines.length > 0 ? 20 + noteLines.length * 20 : 0;
    const noteXml =
      noteLines.length > 0
        ? [
            `  <rect x="${padX}" y="${noteY}" width="${W - padX * 2}" height="${noteH}" rx="10" fill="${palette.cardTint}" />`,
            `  <rect x="${padX}" y="${noteY + 9}" width="3" height="${Math.max(16, noteH - 18)}" rx="1.5" fill="${palette.accent}" />`,
            ...noteLines.map(
              (ln, i) =>
                `  <text x="${padX + 15}" y="${noteY + 25 + i * 20}" font-family="system-ui, -apple-system, sans-serif" font-size="13.5" font-weight="500" fill="${palette.ink}">${escapeXml(ln)}</text>`,
            ),
          ].join('\n')
        : '';

    const fp = getFootprintSummaryText(summary, isZh);
    const heroY = noteLines.length > 0 ? noteY + noteH + 28 : mapY + mapH + 34;
    const dividerY = heroY + 86;
    const kpiY = dividerY + 34;
    const colW = (W - padX * 2) / 3;
    const footerDividerY = H - 72;
    const footerLeft = topPr
      ? `PR · ${topPr.category} ${formatDuration(topPr.durationSec)}`
      : `${summary.activeDays} ${isZh ? '活跃日' : 'ACTIVE DAYS'}`;
    const footerRight = `${summary.gpsActivityCount} ${isZh ? '条定位轨迹' : 'GPS RUNS'}`;

    return [
      ...baseOpen,
      ...headerXml,
      `  <g transform="translate(${mapX}, ${mapY})">`,
      worldMarkup,
      `  </g>`,
      noteXml,
      `  <text x="${padX}" y="${heroY + 10}" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="700" letter-spacing="2" fill="${palette.muted}">${isZh ? '奔跑足迹版图' : 'RUNNING ATLAS'}</text>`,
      `  <text x="${padX}" y="${heroY + 46}" font-family="system-ui, -apple-system, sans-serif" font-size="${fp.headline.length > 16 ? 26 : 32}" font-weight="900" fill="${palette.ink}">${escapeXml(fp.headline)}</text>`,
      `  <text x="${padX}" y="${heroY + 70}" font-family="system-ui, -apple-system, sans-serif" font-size="13" font-weight="600" fill="${palette.accent}">${escapeXml(fp.subline)}</text>`,
      `  <line x1="${padX}" y1="${dividerY}" x2="${W - padX}" y2="${dividerY}" stroke="${palette.hairline}" stroke-width="1" />`,
      `  <text x="${padX}" y="${kpiY}" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '总距离' : 'DISTANCE'}</text>`,
      `  <text x="${padX}" y="${kpiY + 30}" font-family="ui-monospace, Menlo, monospace" font-size="23" font-weight="800" fill="${palette.ink}">${escapeXml(distStr)}</text>`,
      `  <text x="${padX + colW}" y="${kpiY}" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '跑步次数' : 'RUNS'}</text>`,
      `  <text x="${padX + colW}" y="${kpiY + 30}" font-family="ui-monospace, Menlo, monospace" font-size="23" font-weight="800" fill="${palette.accent}">${summary.totalActivities}</text>`,
      `  <text x="${padX + colW * 2}" y="${kpiY}" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '运动时间' : 'MOVING TIME'}</text>`,
      `  <text x="${padX + colW * 2}" y="${kpiY + 30}" font-family="ui-monospace, Menlo, monospace" font-size="23" font-weight="800" fill="${palette.ink}">${escapeXml(timeStr)}</text>`,
      `  <line x1="${padX}" y1="${footerDividerY}" x2="${W - padX}" y2="${footerDividerY}" stroke="${palette.hairline}" stroke-width="1" />`,
      `  <text x="${padX}" y="${H - 38}" font-family="system-ui, -apple-system, sans-serif" font-size="11.5" font-weight="600" fill="${palette.muted}">${escapeXml(footerLeft)}</text>`,
      `  <text x="${W - padX}" y="${H - 38}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10.5" font-weight="600" letter-spacing="0.8" fill="${palette.subtle}">${escapeXml(footerRight)}</text>`,
      `</svg>`,
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // Template 3: Milestone Magazine
  // ---------------------------------------------------------------------------
  if (template === 'milestone_magazine') {
    const heroDist = formatHeroDistanceParts(summary.totalDistanceMeters, unitSystem);
    const emblemSize = 112;
    const emblemX = W - padX - emblemSize;
    const emblemY = 92;
    const emblemRoutes =
      overlayMode === 'shape_stack'
        ? projectStackedRoutes(periodActivities, emblemSize, emblemSize, 10)
        : projectSuperimposedRoutes(periodActivities, emblemSize, emblemSize, 10);
    const emblemMarkup = buildRecapHeatmapSvgInnerMarkup({
      routes: emblemRoutes,
      paletteId,
      viewBoxWidth: emblemSize,
      viewBoxHeight: emblemSize,
      totalDistanceMeters: summary.totalDistanceMeters,
      activityCount: summary.totalActivities,
      isZh,
      showFrameGuides: false,
      overlayMode,
      compact: true,
      strokeScale: 1.25,
    });

    const chartX = padX;
    const chartY = 304;
    const chartW = W - padX * 2;
    const chartH = 216;
    const rhythmMarkup = buildRhythmBarsSvgInnerMarkup({
      bars: summary.rhythmBars,
      paletteId,
      width: chartW,
      height: chartH,
      strokeScale: 1.6,
    });

    const gridTopY = 556;
    const halfW = (W - padX * 2) / 2;
    const midX = padX + halfW;
    const rowH = 92;
    const longestStr = formatDistance(summary.longestRunMeters, unitSystem, 1);
    const bestPaceStr =
      summary.fastestPaceSecPerKm > 0
        ? formatPace(summary.fastestPaceSecPerKm, unitSystem)
        : '—';

    const noteLines =
      showReflection && trimmedNote.length > 0
        ? wrapNoteLines(trimmedNote, /[\u4e00-\u9fff]/.test(trimmedNote) ? 24 : 44, 2)
        : [];
    const noteY = gridTopY + rowH * 2 + 24;
    const noteH = noteLines.length > 0 ? 22 + noteLines.length * 20 : 0;
    const noteXml =
      noteLines.length > 0
        ? [
            `  <rect x="${padX}" y="${noteY}" width="${W - padX * 2}" height="${noteH}" rx="10" fill="${palette.cardTint}" />`,
            `  <rect x="${padX}" y="${noteY + 10}" width="3" height="${Math.max(16, noteH - 20)}" rx="1.5" fill="${palette.accent}" />`,
            ...noteLines.map(
              (ln, i) =>
                `  <text x="${padX + 16}" y="${noteY + 26 + i * 20}" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="500" fill="${palette.ink}">${escapeXml(ln)}</text>`,
            ),
          ].join('\n')
        : '';

    const footerDividerY = H - 72;
    const footerLeft = topPr
      ? `PR · ${topPr.category} ${formatDuration(topPr.durationSec)}`
      : summary.topShoeName
        ? summary.topShoeName
        : `${summary.streakWeeks} ${isZh ? '周连跑' : 'WK STREAK'}`;
    const footerRight = `${hero.eyebrow} · ${hero.headline}`;

    return [
      ...baseOpen,
      ...headerXml,
      // Cover eyebrow + giant distance hero + optional corner emblem
      `  <text x="${padX}" y="110" font-family="ui-monospace, Menlo, monospace" font-size="11.5" font-weight="700" letter-spacing="2" fill="${palette.accent}">${escapeXml(hero.eyebrow)} · ${escapeXml(hero.headline)}</text>`,
      `  <text x="${padX}" y="196" font-family="system-ui, -apple-system, 'Arial Narrow', sans-serif" font-size="${heroDist.value.length >= 6 ? 72 : 84}" font-weight="900" letter-spacing="-2.5" fill="${palette.ink}">${escapeXml(heroDist.value)}</text>`,
      `  <text x="${padX}" y="226" font-family="ui-monospace, Menlo, monospace" font-size="14" font-weight="700" letter-spacing="2" fill="${palette.muted}">${heroDist.unit} · ${summary.totalActivities} ${isZh ? '次训练' : 'RUNS'} · ${summary.activeDays} ${isZh ? '活跃日' : 'ACTIVE DAYS'}</text>`,
      `  <rect x="${emblemX}" y="${emblemY}" width="${emblemSize}" height="${emblemSize}" rx="12" fill="${palette.bgElevated}" stroke="${palette.hairline}" stroke-width="1" />`,
      `  <g transform="translate(${emblemX}, ${emblemY})">`,
      emblemMarkup,
      `  </g>`,
      // Rhythm chart section
      `  <line x1="${padX}" y1="256" x2="${W - padX}" y2="256" stroke="${palette.hairline}" stroke-width="1" />`,
      `  <text x="${padX}" y="282" font-family="ui-monospace, Menlo, monospace" font-size="11" font-weight="700" letter-spacing="1.6" fill="${palette.muted}">${isZh ? '训练跑量节律 (KM)' : 'VOLUME RHYTHM (KM)'}</text>`,
      `  <g transform="translate(${chartX}, ${chartY})">`,
      rhythmMarkup,
      `  </g>`,
      // 2x2 Hairline-divided metrics matrix
      `  <line x1="${padX}" y1="${gridTopY}" x2="${W - padX}" y2="${gridTopY}" stroke="${palette.hairline}" stroke-width="1" />`,
      `  <line x1="${padX}" y1="${gridTopY + rowH}" x2="${W - padX}" y2="${gridTopY + rowH}" stroke="${palette.hairline}" stroke-width="1" />`,
      `  <line x1="${padX}" y1="${gridTopY + rowH * 2}" x2="${W - padX}" y2="${gridTopY + rowH * 2}" stroke="${palette.hairline}" stroke-width="1" />`,
      `  <line x1="${midX}" y1="${gridTopY + 12}" x2="${midX}" y2="${gridTopY + rowH * 2 - 12}" stroke="${palette.hairline}" stroke-width="1" />`,
      // Cell 1,1: Moving Time
      `  <text x="${padX}" y="${gridTopY + 28}" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '运动时间' : 'MOVING TIME'}</text>`,
      `  <text x="${padX}" y="${gridTopY + 66}" font-family="ui-monospace, Menlo, monospace" font-size="28" font-weight="800" fill="${palette.ink}">${escapeXml(timeStr)}</text>`,
      // Cell 1,2: Elevation Gain
      `  <text x="${midX + 20}" y="${gridTopY + 28}" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '累计爬升' : 'ELEVATION GAIN'}</text>`,
      `  <text x="${midX + 20}" y="${gridTopY + 66}" font-family="ui-monospace, Menlo, monospace" font-size="28" font-weight="800" fill="${palette.ink}">${escapeXml(elevStr)}</text>`,
      // Cell 2,1: Longest Run
      `  <text x="${padX}" y="${gridTopY + rowH + 28}" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '最长单次' : 'LONGEST RUN'}</text>`,
      `  <text x="${padX}" y="${gridTopY + rowH + 66}" font-family="ui-monospace, Menlo, monospace" font-size="28" font-weight="800" fill="${palette.accent}">${escapeXml(longestStr)}</text>`,
      // Cell 2,2: Fastest Pace
      `  <text x="${midX + 20}" y="${gridTopY + rowH + 28}" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '最佳配速' : 'BEST PACE'}</text>`,
      `  <text x="${midX + 20}" y="${gridTopY + rowH + 66}" font-family="ui-monospace, Menlo, monospace" font-size="28" font-weight="800" fill="${palette.ink}">${escapeXml(bestPaceStr)}</text>`,
      noteXml,
      `  <line x1="${padX}" y1="${footerDividerY}" x2="${W - padX}" y2="${footerDividerY}" stroke="${palette.hairline}" stroke-width="1" />`,
      `  <text x="${padX}" y="${H - 38}" font-family="system-ui, -apple-system, sans-serif" font-size="11.5" font-weight="600" fill="${palette.muted}">${escapeXml(footerLeft)}</text>`,
      `  <text x="${W - padX}" y="${H - 38}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10.5" font-weight="600" letter-spacing="0.8" fill="${palette.subtle}">${escapeXml(footerRight)}</text>`,
      `</svg>`,
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // Template 1: Heatmap Editorial (Default Classic RunCut)
  // ---------------------------------------------------------------------------
  const mapX = 28;
  const mapY = 82;
  const mapW = W - mapX * 2;
  const noteLines =
    showReflection && trimmedNote.length > 0
      ? wrapNoteLines(trimmedNote, /[\u4e00-\u9fff]/.test(trimmedNote) ? 24 : 44, 3)
      : [];
  const mapH = noteLines.length > 0 ? 452 : 536;

  const exportRoutes =
    overlayMode === 'shape_stack'
      ? projectStackedRoutes(periodActivities, mapW, mapH, 24)
      : projectSuperimposedRoutes(periodActivities, mapW, mapH, 24);
  const heatmapMarkup = buildRecapHeatmapSvgInnerMarkup({
    routes: exportRoutes,
    paletteId,
    viewBoxWidth: mapW,
    viewBoxHeight: mapH,
    totalDistanceMeters: summary.totalDistanceMeters,
    activityCount: summary.totalActivities,
    isZh,
    showFrameGuides: true,
    overlayMode,
    strokeScale: 1.35,
  });

  const noteBlockY = mapY + mapH + 14;
  const noteBlockH = noteLines.length > 0 ? 22 + noteLines.length * 20 : 0;
  const heroTopY = noteLines.length > 0 ? noteBlockY + noteBlockH + 26 : mapY + mapH + 34;

  const noteXml =
    noteLines.length > 0
      ? [
          `  <rect x="${padX}" y="${noteBlockY}" width="${W - padX * 2}" height="${noteBlockH}" rx="10" fill="${palette.cardTint}" />`,
          `  <rect x="${padX}" y="${noteBlockY + 10}" width="3" height="${Math.max(18, noteBlockH - 20)}" rx="1.5" fill="${palette.accent}" />`,
          ...noteLines.map(
            (ln, i) =>
              `  <text x="${padX + 16}" y="${noteBlockY + 26 + i * 20}" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="500" fill="${palette.ink}">${escapeXml(ln)}</text>`,
          ),
        ].join('\n')
      : '';

  const dividerY = heroTopY + 86;
  const kpiY = dividerY + 34;
  const footerDividerY = H - 72;
  const footerLeft = topPr
    ? `PR · ${topPr.category} ${formatDuration(topPr.durationSec)}`
    : summary.topShoeName
      ? summary.topShoeName
      : `${summary.activeDays} ${isZh ? '活跃日' : 'ACTIVE DAYS'}`;
  const includedCount =
    overlayMode === 'shape_stack'
      ? summary.stackedHeatmap.includedRunCount
      : summary.heatmap.includedRunCount;
  const footerRight =
    includedCount > 0
      ? overlayMode === 'shape_stack'
        ? `${includedCount} ${isZh ? '条轨迹形态叠加' : 'ROUTES STACKED'}`
        : `${includedCount} ${isZh ? '条 GPS 轨迹叠加' : 'GPS ROUTES OVERLAID'}`
      : isZh
        ? 'OPENRUNNER 运动档案'
        : 'OPENRUNNER ARCHIVE';

  const heroHeadlineSize =
    hero.headline.length >= 11
      ? 34
      : hero.headline.length >= 9
        ? 40
        : hero.headline.length >= 6
          ? 48
          : 56;
  const colW = (W - padX * 2) / 3;

  return [
    ...baseOpen,
    ...headerXml,
    `  <g transform="translate(${mapX}, ${mapY})">`,
    heatmapMarkup,
    `  </g>`,
    noteXml,
    `  <text x="${padX}" y="${heroTopY + 12}" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="700" letter-spacing="2" fill="${palette.muted}">${escapeXml(hero.eyebrow)}</text>`,
    `  <text x="${padX}" y="${heroTopY + 64}" font-family="system-ui, -apple-system, 'Arial Narrow', sans-serif" font-size="${heroHeadlineSize}" font-weight="900" letter-spacing="-1" fill="${palette.ink}">${escapeXml(hero.headline)}</text>`,
    `  <line x1="336" y1="${heroTopY + 6}" x2="336" y2="${heroTopY + 68}" stroke="${palette.hairline}" stroke-width="1" />`,
    `  <text x="356" y="${heroTopY + 42}" font-family="system-ui, -apple-system, sans-serif" font-size="40" font-weight="900" fill="${palette.accent}">${summary.totalActivities}</text>`,
    `  <text x="356" y="${heroTopY + 64}" font-family="ui-monospace, Menlo, monospace" font-size="10.5" font-weight="600" letter-spacing="1" fill="${palette.muted}">${escapeXml(hero.activitySub.slice(0, 26))}</text>`,
    `  <line x1="${padX}" y1="${dividerY}" x2="${W - padX}" y2="${dividerY}" stroke="${palette.hairline}" stroke-width="1" />`,
    `  <text x="${padX}" y="${kpiY}" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '总距离' : 'TOTAL DISTANCE'}</text>`,
    `  <text x="${padX}" y="${kpiY + 30}" font-family="ui-monospace, Menlo, monospace" font-size="23" font-weight="800" fill="${palette.ink}">${escapeXml(distStr)}</text>`,
    `  <text x="${padX + colW}" y="${kpiY}" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '运动时间' : 'MOVING TIME'}</text>`,
    `  <text x="${padX + colW}" y="${kpiY + 30}" font-family="ui-monospace, Menlo, monospace" font-size="23" font-weight="800" fill="${palette.ink}">${escapeXml(timeStr)}</text>`,
    `  <text x="${padX + colW * 2}" y="${kpiY}" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '累计爬升' : 'ELEVATION GAIN'}</text>`,
    `  <text x="${padX + colW * 2}" y="${kpiY + 30}" font-family="ui-monospace, Menlo, monospace" font-size="23" font-weight="800" fill="${palette.ink}">${escapeXml(elevStr)}</text>`,
    `  <line x1="${padX}" y1="${footerDividerY}" x2="${W - padX}" y2="${footerDividerY}" stroke="${palette.hairline}" stroke-width="1" />`,
    `  <text x="${padX}" y="${H - 38}" font-family="system-ui, -apple-system, sans-serif" font-size="11.5" font-weight="600" fill="${palette.muted}">${escapeXml(footerLeft)}</text>`,
    `  <text x="${W - padX}" y="${H - 38}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10.5" font-weight="600" letter-spacing="0.8" fill="${palette.subtle}">${escapeXml(footerRight)}</text>`,
    `</svg>`,
  ].join('\n');
}

async function tryDownloadPngOnWeb(
  svgString: string,
  width: number,
  height: number,
  filename: string,
): Promise<boolean> {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || typeof Image === 'undefined') {
    return false;
  }
  try {
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = (err) => reject(err);
      el.src = url;
    });
    const scale = 2; // 540x960 -> crisp 1080x1920 PNG
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      URL.revokeObjectURL(url);
      return false;
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(url);

    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob) => resolve(blob), 'image/png'),
    );
    if (!pngBlob) return false;
    const pngUrl = URL.createObjectURL(pngBlob);
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(pngUrl), 1500);
    return true;
  } catch {
    return false;
  }
}

export function RecapPosterModal({
  visible,
  initialPeriod = 'year',
  onClose,
}: RecapPosterModalProps): React.ReactElement | null {
  const {
    activities,
    prs,
    shoes,
    profile,
    activePlan,
    unitSystem,
    locale,
    theme,
    loadActivitiesTrackpointsMap,
  } = useCoreApp();
  const { colors, surface, skinId, mode } = theme;
  const { width: windowWidth } = useWindowDimensions();
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const controlRadius = isZine || isChrono ? 6 : 10;
  const chipRadius = isZine || isChrono ? 6 : 8;
  const innerRadius = Math.max(4, controlRadius - 3);
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  const latestActivityDate = useMemo(() => {
    let best = '';
    for (const a of activities) {
      const d = toActivityDayKey(a.startedAt);
      if (d > best) best = d;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(best)) {
      return best;
    }
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }, [activities]);

  const defaultYear = Number(latestActivityDate.slice(0, 4)) || new Date().getFullYear();
  const defaultMonth = Number(latestActivityDate.slice(5, 7)) || new Date().getMonth() + 1;

  const [period, setPeriod] = useState<RecapPeriodType>(() => normalizeUiPeriod(initialPeriod));
  const [selectedYear, setSelectedYear] = useState<number>(defaultYear);
  const [selectedMonth, setSelectedMonth] = useState<number>(defaultMonth);
  const [manualTemplate, setManualTemplate] = useState<RecapPosterTemplate | null>(null);
  const [overlayMode, setOverlayMode] = useState<RecapRouteOverlayMode>('geo_actual');
  const [paletteId, setPaletteId] = useState<RecapPosterPaletteId>('olive_neon');
  const [showReflection, setShowReflection] = useState<boolean>(true);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [isExportingPng, setIsExportingPng] = useState<boolean>(false);
  const posterCaptureRef = useRef<PosterCaptureViewNode>(null);
  const canNativePngExport = isNativePosterPngExportSupported();

  useEffect(() => {
    if (!visible) {
      setHydratedTrackpointsMap(new Map());
      return;
    }
    setPeriod(normalizeUiPeriod(initialPeriod));
    setSelectedYear(defaultYear);
    setSelectedMonth(defaultMonth);
    setManualTemplate(null);
    setOverlayMode('geo_actual');
  }, [visible, initialPeriod, defaultYear, defaultMonth]);

  const isWide = windowWidth >= 768;

  // 9:16 editorial poster dimensions balanced for 390x844 mobile & 1280x800 desktop
  const posterWidth = isWide ? 316 : Math.min(312, Math.max(256, windowWidth - 56));
  const posterHeight = Math.round(posterWidth * (16 / 9));
  const artworkWidth = posterWidth - 32;
  const heatmapHeight = Math.round(posterHeight * (showReflection ? 0.44 : 0.51));
  const worldMapHeight = Math.round(posterHeight * (showReflection ? 0.44 : 0.50));
  const compactEmblemWidth = Math.round(posterWidth * 0.56);
  const compactEmblemHeight = Math.round(compactEmblemWidth * 0.84);
  const cornerEmblemSize = 62;

  interface HydratedTrackpointsEntry {
    updatedAt?: string;
    trackpointCount?: number;
    points: TrackPoint[];
  }
  const [hydratedTrackpointsMap, setHydratedTrackpointsMap] = useState<
    Map<string, HydratedTrackpointsEntry>
  >(() => new Map());
  const activitiesRef = useRef(activities);
  activitiesRef.current = activities;

  const baseSummary = useMemo(
    () =>
      buildRecapSummary({
        period,
        year: selectedYear,
        month: selectedMonth,
        referenceDateIso: latestActivityDate,
        activities,
        prs,
        shoes,
        profile,
        activePlan: activePlan?.plan ?? null,
        heatmapWidth: artworkWidth,
        heatmapHeight,
        heatmapPadding: 14,
      }),
    [
      period,
      selectedYear,
      selectedMonth,
      latestActivityDate,
      activities,
      prs,
      shoes,
      profile,
      activePlan?.plan,
      artworkWidth,
      heatmapHeight,
    ],
  );

  const periodActivityIds = useMemo(() => {
    const inPeriod = filterActivitiesForSummary(activities, baseSummary);
    return new Set(inPeriod.map((a) => a.id));
  }, [activities, baseSummary]);

  useEffect(() => {
    setHydratedTrackpointsMap((prev) => {
      if (prev.size === 0) return prev;
      const byId = new Map(activities.map((a) => [a.id, a]));
      let changed = false;
      const next = new Map(prev);
      for (const [id, entry] of prev.entries()) {
        const current = byId.get(id);
        if (
          !periodActivityIds.has(id) ||
          !current ||
          current.updatedAt !== entry.updatedAt ||
          current.trackpointCount !== entry.trackpointCount
        ) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activities, periodActivityIds]);

  const missingTrackpointTargets = useMemo(() => {
    if (!visible) return [];
    const inPeriod = filterActivitiesForSummary(activities, baseSummary);
    return inPeriod
      .filter((a) => {
        if ((a.trackpoints && a.trackpoints.length > 0) || (a.trackpointCount ?? 0) <= 0) {
          return false;
        }
        const cached = hydratedTrackpointsMap.get(a.id);
        return (
          !cached ||
          cached.updatedAt !== a.updatedAt ||
          cached.trackpointCount !== a.trackpointCount
        );
      })
      .map((a) => ({
        id: a.id,
        updatedAt: a.updatedAt,
        trackpointCount: a.trackpointCount,
      }));
  }, [visible, activities, baseSummary, hydratedTrackpointsMap]);

  const missingTargetsKey = useMemo(
    () =>
      missingTrackpointTargets
        .map((t) => `${t.id}@${t.updatedAt ?? ''}:${t.trackpointCount ?? ''}`)
        .join('|'),
    [missingTrackpointTargets],
  );

  useEffect(() => {
    if (!visible || missingTrackpointTargets.length === 0) return;
    let cancelled = false;
    const expectedById = new Map(
      missingTrackpointTargets.map((t) => [t.id, t]),
    );
    const ids = missingTrackpointTargets.map((t) => t.id);
    void loadActivitiesTrackpointsMap(ids)
      .then((loaded) => {
        if (cancelled || loaded.size === 0) return;
        const currentById = new Map(activitiesRef.current.map((a) => [a.id, a]));
        setHydratedTrackpointsMap((prev) => {
          const next = new Map(prev);
          let changed = false;
          for (const [id, pts] of loaded.entries()) {
            const expected = expectedById.get(id);
            const current = currentById.get(id);
            if (!expected || !current) continue;
            if (
              current.updatedAt !== expected.updatedAt ||
              current.trackpointCount !== expected.trackpointCount
            ) {
              continue;
            }
            next.set(id, {
              updatedAt: expected.updatedAt,
              trackpointCount: expected.trackpointCount,
              points: pts,
            });
            changed = true;
          }
          return changed ? next : prev;
        });
      })
      .catch(() => {
        // Keep recap poster usable with summary stats if lazy trackpoint fetch fails
      });
    return () => {
      cancelled = true;
    };
  }, [visible, missingTargetsKey, loadActivitiesTrackpointsMap]);

  const hydratedActivities = useMemo<ActivityRecord[]>(() => {
    if (hydratedTrackpointsMap.size === 0) return activities;
    return activities.map((a) => {
      if (a.trackpoints && a.trackpoints.length > 0) return a;
      const entry = hydratedTrackpointsMap.get(a.id);
      if (
        !entry ||
        entry.updatedAt !== a.updatedAt ||
        entry.trackpointCount !== a.trackpointCount ||
        entry.points.length === 0
      ) {
        return a;
      }
      return { ...a, trackpoints: entry.points };
    });
  }, [activities, hydratedTrackpointsMap]);

  const summary = useMemo(
    () =>
      hydratedTrackpointsMap.size === 0
        ? baseSummary
        : buildRecapSummary({
            period,
            year: selectedYear,
            month: selectedMonth,
            referenceDateIso: latestActivityDate,
            activities: hydratedActivities,
            prs,
            shoes,
            profile,
            activePlan: activePlan?.plan ?? null,
            heatmapWidth: artworkWidth,
            heatmapHeight,
            heatmapPadding: 14,
          }),
    [
      hydratedTrackpointsMap.size,
      baseSummary,
      period,
      selectedYear,
      selectedMonth,
      latestActivityDate,
      hydratedActivities,
      prs,
      shoes,
      profile,
      activePlan?.plan,
      artworkWidth,
      heatmapHeight,
    ],
  );

  const activeTemplate: RecapPosterTemplate = manualTemplate ?? summary.recommendedTemplate;
  const palette = RECAP_POSTER_PALETTES[paletteId];
  const hero = useMemo(
    () => getHeroMeta({ summary, period, year: selectedYear, month: selectedMonth, isZh }),
    [summary, period, selectedYear, selectedMonth, isZh],
  );
  const footprintSummary = useMemo(
    () => getFootprintSummaryText(summary, isZh),
    [summary, isZh],
  );

  const periodActivities = useMemo(
    () => filterActivitiesForSummary(hydratedActivities, summary),
    [hydratedActivities, summary],
  );

  // Instant dual route overlay switching from precomputed heatmap / stackedHeatmap
  const activeHeatmapData =
    overlayMode === 'shape_stack' ? summary.stackedHeatmap : summary.heatmap;

  // Compact emblem routes for postcard & magazine corner emblem
  const postcardRoutes = useMemo(() => {
    if (activeTemplate !== 'minimal_postcard') return [];
    return overlayMode === 'shape_stack'
      ? projectStackedRoutes(periodActivities, compactEmblemWidth, compactEmblemHeight, 10)
      : projectSuperimposedRoutes(periodActivities, compactEmblemWidth, compactEmblemHeight, 10);
  }, [
    activeTemplate,
    overlayMode,
    periodActivities,
    compactEmblemWidth,
    compactEmblemHeight,
  ]);

  const magazineCornerRoutes = useMemo(() => {
    if (activeTemplate !== 'milestone_magazine') return [];
    return overlayMode === 'shape_stack'
      ? projectStackedRoutes(periodActivities, cornerEmblemSize, cornerEmblemSize, 6)
      : projectSuperimposedRoutes(periodActivities, cornerEmblemSize, cornerEmblemSize, 6);
  }, [activeTemplate, overlayMode, periodActivities]);

  const reflectionText = noteDrafts[summary.id] ?? summary.suggestedCaption;
  const setReflectionText = (text: string) => {
    setNoteDrafts((prev) => ({ ...prev, [summary.id]: text }));
  };

  const showNotice = (msg: string) => {
    setStatusFeedback(msg);
    setTimeout(() => setStatusFeedback(null), 2800);
  };

  const handleStep = (delta: number) => {
    if (period === 'year') {
      setSelectedYear((y) => Math.max(2010, Math.min(2035, y + delta)));
      return;
    }
    if (period === 'month') {
      const total = selectedYear * 12 + (selectedMonth - 1) + delta;
      const nextY = Math.max(2010, Math.min(2035, Math.floor(total / 12)));
      const nextM = (((total % 12) + 12) % 12) + 1;
      setSelectedYear(nextY);
      setSelectedMonth(nextM);
    }
  };

  const buildCurrentSvg = () =>
    buildRecapPosterSvgString({
      summary,
      period,
      year: selectedYear,
      month: selectedMonth,
      template: activeTemplate,
      overlayMode,
      paletteId,
      unitSystem,
      isZh,
      showReflection,
      reflectionText,
      activities: hydratedActivities,
    });

  const handleExportPngOrShare = async () => {
    if (isExportingPng) return;
    const baseName = `openrunner-recap-${sanitizeFilenameSegment(summary.id)}-${activeTemplate}-${paletteId}`;

    if (Platform.OS === 'web') {
      const svg = buildCurrentSvg();
      const pngName = `${baseName}.png`;
      const ok = await tryDownloadPngOnWeb(svg, 540, 960, pngName);
      if (ok) {
        showNotice(isZh ? `已导出 ${pngName}` : `Exported ${pngName}`);
        return;
      }
      const res = await exportOrShareTextFile({
        filename: `${baseName}.svg`,
        content: svg,
        mimeType: 'image/svg+xml',
        dialogTitle: isZh ? '分享运动海报' : 'Share Recap Poster',
      });
      showNotice(
        res.method === 'download'
          ? isZh
            ? `已保存 ${res.filename}`
            : `Saved ${res.filename}`
          : isZh
            ? '已复制'
            : 'Copied',
      );
      return;
    }

    if (canNativePngExport) {
      setIsExportingPng(true);
      try {
        const captured = await capturePosterViewToPng(posterCaptureRef, {
          filename: `${baseName}.png`,
          targetWidth: 1080,
          backgroundColorHex: palette.bg,
        });
        if (captured) {
          const shared = await sharePngUri(
            captured.uri,
            isZh ? '分享高清海报 PNG' : 'Share Poster PNG',
          );
          showNotice(
            shared
              ? isZh
                ? `已生成 ${captured.width}×${captured.height} 高清 PNG`
                : `Shared ${captured.width}×${captured.height} PNG`
              : isZh
                ? '当前设备不支持系统分享'
                : 'Sharing unavailable on this device',
          );
          return;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showNotice(isZh ? `PNG 生成失败：${msg}` : `PNG export failed: ${msg}`);
        return;
      } finally {
        setIsExportingPng(false);
      }
    }

    const svg = buildCurrentSvg();
    const res = await exportOrShareTextFile({
      filename: `${baseName}.svg`,
      content: svg,
      mimeType: 'image/svg+xml',
      dialogTitle: isZh ? '分享运动海报' : 'Share Recap Poster',
    });
    showNotice(
      res.method === 'download'
        ? isZh
          ? `已保存 ${res.filename}`
          : `Saved ${res.filename}`
        : res.method === 'share'
          ? isZh
            ? '已打开分享面板'
            : 'Opened share sheet'
          : isZh
            ? '已复制'
            : 'Copied',
    );
  };

  const handleSavePngToGallery = async () => {
    if (isExportingPng || !canNativePngExport) return;
    const baseName = `openrunner-recap-${sanitizeFilenameSegment(summary.id)}-${activeTemplate}-${paletteId}`;
    setIsExportingPng(true);
    try {
      const captured = await capturePosterViewToPng(posterCaptureRef, {
        filename: `${baseName}.png`,
        targetWidth: 1080,
        backgroundColorHex: palette.bg,
      });
      if (!captured) {
        showNotice(isZh ? '当前环境不支持保存相册' : 'Gallery save unavailable');
        return;
      }
      const res = await savePngUriToGallery(captured.uri, `${baseName}.png`);
      if (res.saved) {
        showNotice(
          isZh
            ? '已保存高清 PNG 至相册 Pictures/openRunner'
            : 'Saved PNG to Pictures/openRunner',
        );
      } else {
        showNotice(
          res.message ||
            (isZh ? '保存相册失败，请改用分享' : 'Could not save to gallery; try Share'),
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice(isZh ? `保存相册失败：${msg}` : `Gallery save failed: ${msg}`);
    } finally {
      setIsExportingPng(false);
    }
  };

  const handleExportSvg = async () => {
    const svg = buildCurrentSvg();
    const baseName = `openrunner-recap-${sanitizeFilenameSegment(summary.id)}-${activeTemplate}-${paletteId}`;
    const res = await exportOrShareTextFile({
      filename: `${baseName}.svg`,
      content: svg,
      mimeType: 'image/svg+xml',
      dialogTitle: isZh ? '导出矢量海报 SVG' : 'Export Vector SVG',
    });
    showNotice(
      res.method === 'download'
        ? isZh
          ? `已导出 ${res.filename}`
          : `Exported ${res.filename}`
        : res.method === 'share'
          ? isZh
            ? '已打开 SVG 分享'
            : 'Opened SVG share sheet'
          : isZh
            ? '已复制 SVG'
            : 'SVG copied',
    );
  };

  const handleCopySummary = async () => {
    const lines = [
      `openRunner · ${hero.eyebrow} (${hero.headline})`,
      summary.distinctCityCount > 0 ? footprintSummary.headline : null,
      `${isZh ? '运动次数' : 'Activities'}: ${summary.totalActivities}${summary.periodRangeLabel ? ` · ${summary.periodRangeLabel}` : ''}`,
      `${isZh ? '总距离' : 'Total Distance'}: ${formatDistance(summary.totalDistanceMeters, unitSystem, 1)}`,
      `${isZh ? '运动时间' : 'Moving Time'}: ${formatRecapMovingTime(summary.totalMovingSec)}`,
      `${isZh ? '累计爬升' : 'Elevation Gain'}: +${formatElevation(summary.totalElevationGainMeters, unitSystem)}`,
      summary.prHighlights[0]
        ? `PR: ${summary.prHighlights[0].category} ${formatDuration(summary.prHighlights[0].durationSec)}`
        : null,
      summary.topShoeName ? `${isZh ? '主力跑鞋' : 'Top Shoe'}: ${summary.topShoeName}` : null,
      showReflection && reflectionText.trim() ? `\n"${reflectionText.trim()}"` : null,
    ].filter(Boolean);
    await copyTextToClipboard(lines.join('\n'));
    showNotice(isZh ? '已复制摘要文案' : 'Summary copied');
  };

  if (!visible) return null;

  const periodOptions: Array<{ id: RecapPeriodType; label: string }> = [
    { id: 'year', label: isZh ? '年度' : 'Year' },
    { id: 'month', label: isZh ? '月度' : 'Month' },
    { id: 'week', label: isZh ? '本周' : 'Week' },
    { id: 'block', label: isZh ? '周期' : 'Block' },
    { id: 'milestone', label: isZh ? '全部' : 'All' },
  ];

  const showOverlayToggle =
    activeTemplate === 'heatmap_editorial' ||
    activeTemplate === 'minimal_postcard' ||
    (activeTemplate === 'milestone_magazine' && summary.gpsActivityCount > 0);

  const showOutlierShortcut =
    activeTemplate === 'heatmap_editorial' &&
    overlayMode === 'geo_actual' &&
    summary.heatmap.excludedOutlierCount > 0;

  const topPr = summary.prHighlights[0];
  const isLongHeadline = hero.headline.length >= 9;
  const heroFontSize =
    hero.headline.length >= 11
      ? 17
      : hero.headline.length >= 9
        ? 20
        : hero.headline.length >= 6
          ? 25
          : 31;

  const heroDist = formatHeroDistanceParts(summary.totalDistanceMeters, unitSystem);
  const longestStr = formatDistance(summary.longestRunMeters, unitSystem, 1);
  const bestPaceStr =
    summary.fastestPaceSecPerKm > 0
      ? formatPace(summary.fastestPaceSecPerKm, unitSystem)
      : '—';

  const topTagRight =
    activeTemplate === 'world_footprint'
      ? isZh
        ? `${hero.compactPeriod} · 足迹`
        : `${hero.compactPeriod} · ATLAS`
      : activeTemplate === 'milestone_magazine'
        ? `ISSUE · ${hero.compactPeriod}`
        : overlayMode === 'shape_stack'
          ? isZh
            ? `${hero.topTag} · 叠加`
            : `${hero.topTag} · STACK`
          : hero.topTag;

  const periodAndStepper = (
    <View style={styles.controlGroup}>
      <View
        style={[
          styles.segmentTrack,
          {
            backgroundColor: colors.surfaceMuted,
            borderRadius: controlRadius,
          },
        ]}
      >
        {periodOptions.map((opt) => {
          const active = period === opt.id;
          return (
            <Pressable
              key={opt.id}
              onPress={() => setPeriod(opt.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[
                styles.segmentBtn,
                {
                  borderRadius: innerRadius,
                  backgroundColor: active ? colors.surface : 'transparent',
                  shadowOpacity: active ? (mode === 'dark' ? 0.24 : 0.08) : 0,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.segmentText,
                  {
                    color: active ? colors.textPrimary : colors.textSecondary,
                    fontWeight: active ? '600' : '500',
                  },
                ]}
              >
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {period === 'year' || period === 'month' ? (
        <View style={styles.stepperRow}>
          <Pressable
            onPress={() => handleStep(-1)}
            accessibilityLabel={isZh ? '上一期' : 'Previous period'}
            style={[
              styles.stepperBtn,
              { backgroundColor: colors.surfaceMuted, borderRadius: chipRadius },
            ]}
          >
            <Ionicons name="chevron-back" size={15} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.stepperLabel, { color: colors.textPrimary }]}>
            {period === 'year'
              ? String(selectedYear)
              : `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`}
          </Text>
          <Pressable
            onPress={() => handleStep(1)}
            accessibilityLabel={isZh ? '下一期' : 'Next period'}
            style={[
              styles.stepperBtn,
              { backgroundColor: colors.surfaceMuted, borderRadius: chipRadius },
            ]}
          >
            <Ionicons name="chevron-forward" size={15} color={colors.textPrimary} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  const templateSelector = (
    <View style={styles.controlGroup}>
      <View style={styles.controlHeaderRow}>
        <Text style={[styles.controlLabel, { color: colors.textMuted }]}>
          {isZh ? '海报模板' : 'TEMPLATE'}
        </Text>
        <Text style={[styles.controlHint, { color: colors.textMuted }]}>
          {isZh ? '圆点为智能推荐' : 'Dot marks recommended'}
        </Text>
      </View>
      <View style={styles.templateRow}>
        {TEMPLATE_OPTIONS.map((tpl) => {
          const active = activeTemplate === tpl.id;
          const isRecommended = summary.recommendedTemplate === tpl.id;
          return (
            <Pressable
              key={tpl.id}
              testID={`recap-template-${tpl.id}`}
              onPress={() => setManualTemplate(tpl.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={isZh ? tpl.labelZh : tpl.labelEn}
              style={[
                styles.templateChip,
                {
                  borderRadius: chipRadius,
                  backgroundColor: active ? colors.accent : colors.surfaceMuted,
                },
              ]}
            >
              <View style={styles.templateChipTop}>
                <Ionicons
                  name={tpl.icon}
                  size={13}
                  color={active ? colors.accentText : colors.textSecondary}
                />
                {isRecommended ? (
                  <View
                    style={[
                      styles.recBadge,
                      {
                        backgroundColor: active
                          ? 'rgba(0,0,0,0.16)'
                          : colors.accentSoft,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.recDot,
                        { backgroundColor: active ? colors.accentText : colors.accent },
                      ]}
                    />
                    <Text
                      style={[
                        styles.recText,
                        {
                          color: active
                            ? colors.accentText
                            : isZine
                              ? colors.textPrimary
                              : colors.accent,
                        },
                      ]}
                    >
                      {isZh ? '推荐' : 'REC'}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text
                numberOfLines={1}
                style={[
                  styles.templateLabel,
                  {
                    color: active ? colors.accentText : colors.textPrimary,
                    fontWeight: active ? '700' : '500',
                  },
                ]}
              >
                {isZh ? tpl.labelZh : tpl.labelEn}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  const overlayModeControl = showOverlayToggle ? (
    <View style={styles.controlGroup}>
      <Text style={[styles.controlLabel, { color: colors.textMuted }]}>
        {isZh ? '轨迹叠加模式' : 'ROUTE OVERLAY'}
      </Text>
      <View
        style={[
          styles.overlayTrack,
          { backgroundColor: colors.surfaceMuted, borderRadius: controlRadius },
        ]}
      >
        {(
          [
            { id: 'geo_actual', labelZh: '实际定位', labelEn: 'Actual Geo' },
            { id: 'shape_stack', labelZh: '轨迹叠加', labelEn: 'Shape Stack' },
          ] as const
        ).map((opt) => {
          const active = overlayMode === opt.id;
          return (
            <Pressable
              key={opt.id}
              testID={`recap-overlay-${opt.id}`}
              onPress={() => setOverlayMode(opt.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[
                styles.segmentBtn,
                {
                  borderRadius: innerRadius,
                  backgroundColor: active ? colors.surface : 'transparent',
                  shadowOpacity: active ? (mode === 'dark' ? 0.22 : 0.08) : 0,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.segmentText,
                  {
                    color: active ? colors.textPrimary : colors.textSecondary,
                    fontWeight: active ? '600' : '500',
                  },
                ]}
              >
                {isZh ? opt.labelZh : opt.labelEn}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {showOutlierShortcut ? (
        <View
          style={[
            styles.outlierCallout,
            { backgroundColor: colors.surfaceMuted, borderRadius: chipRadius },
          ]}
        >
          <View style={styles.outlierTextRow}>
            <Ionicons name="compass-outline" size={13} color={colors.textSecondary} />
            <Text style={[styles.outlierInfoText, { color: colors.textSecondary }]}>
              {isZh
                ? `已过滤 ${summary.heatmap.excludedOutlierCount} 条异地轨迹`
                : `${summary.heatmap.excludedOutlierCount} remote-city runs filtered`}
            </Text>
          </View>
          <View style={styles.outlierActions}>
            <Pressable
              onPress={() => setManualTemplate('world_footprint')}
              style={[styles.outlierLinkBtn, { backgroundColor: colors.surface, borderRadius: 6 }]}
            >
              <Text style={[styles.outlierLinkText, { color: colors.textPrimary }]}>
                {isZh ? '环球足迹' : 'Atlas'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setOverlayMode('shape_stack')}
              style={[styles.outlierLinkBtn, { backgroundColor: colors.surface, borderRadius: 6 }]}
            >
              <Text style={[styles.outlierLinkText, { color: colors.textPrimary }]}>
                {isZh ? '形态叠加' : 'Stack All'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  ) : null;

  // ---------------------------------------------------------------------------
  // Live 9:16 Poster Preview (4 Templates)
  // ---------------------------------------------------------------------------
  const renderPosterInner = () => {
    // 4. Minimal Postcard
    if (activeTemplate === 'minimal_postcard') {
      const useMiniWorldMap =
        summary.distinctCountryCount >= 2 && overlayMode === 'geo_actual';
      const quoteBody =
        showReflection && reflectionText.trim().length > 0
          ? reflectionText.trim()
          : summary.suggestedCaption;

      return (
        <View
          style={[
            styles.postcardMatte,
            {
              backgroundColor: palette.isLight
                ? 'rgba(234, 230, 220, 0.36)'
                : 'rgba(255, 255, 255, 0.03)',
              borderColor: palette.hairline,
            },
          ]}
        >
          {/* Top stamp row */}
          <View style={[styles.postcardTopBar, { borderBottomColor: palette.hairline }]}>
            <Text numberOfLines={1} style={[styles.postcardEyebrow, { color: palette.muted }]}>
              {hero.eyebrow}
            </Text>
            <Text numberOfLines={1} style={[styles.postcardTag, { color: palette.subtle }]}>
              {hero.topTag}
            </Text>
          </View>

          {/* Centered small-scale emblem or mini pin map */}
          <View style={styles.postcardArtWrap}>
            {useMiniWorldMap ? (
              <RecapWorldMapSvg
                locations={summary.locations}
                paletteId={paletteId}
                width={compactEmblemWidth}
                height={compactEmblemHeight}
                unitSystem={unitSystem}
                isZh={isZh}
                compact
                showFrameGuides
              />
            ) : (
              <RecapHeatmapSvg
                routes={postcardRoutes}
                paletteId={paletteId}
                width={compactEmblemWidth}
                height={compactEmblemHeight}
                totalDistanceMeters={summary.totalDistanceMeters}
                activityCount={summary.totalActivities}
                isZh={isZh}
                showFrameGuides={false}
                overlayMode={overlayMode}
                compact
              />
            )}
          </View>

          {/* Accent rule + prominent editorial reflection hero */}
          <View style={styles.postcardQuoteSection}>
            <View style={[styles.postcardRule, { backgroundColor: palette.accent }]} />
            <Text
              numberOfLines={4}
              style={[styles.postcardQuoteText, { color: palette.ink }]}
            >
              {quoteBody}
            </Text>
            <Text numberOfLines={1} style={[styles.postcardSubMeta, { color: palette.muted }]}>
              {summary.distinctCityCount > 0
                ? footprintSummary.headline
                : `${summary.totalActivities} ${isZh ? '次奔跑' : 'RUNS'} · ${formatRecapMovingTime(summary.totalMovingSec)}`}
            </Text>
          </View>

          {/* Clean single-line Swiss footer */}
          <View style={[styles.postcardFooter, { borderTopColor: palette.hairline }]}>
            <Text numberOfLines={1} style={[styles.postcardFooterText, { color: palette.muted }]}>
              {`openRunner · ${hero.compactPeriod} · ${formatDistance(summary.totalDistanceMeters, unitSystem, 1)}`}
            </Text>
          </View>
        </View>
      );
    }

    // Shared Top Header for Templates 1, 2, 3
    const sharedTopBar = (
      <View style={[styles.posterTopBar, { borderBottomColor: palette.hairline }]}>
        <View style={styles.posterBrandRow}>
          <View style={[styles.posterBrandMark, { backgroundColor: palette.accent }]} />
          <Text style={[styles.posterBrandText, { color: palette.ink }]}>openRunner</Text>
        </View>
        <Text numberOfLines={1} style={[styles.posterTopTag, { color: palette.muted }]}>
          {topTagRight}
        </Text>
      </View>
    );

    // 2. World Footprint Template
    if (activeTemplate === 'world_footprint') {
      return (
        <>
          {sharedTopBar}

          <View style={styles.posterMapWrap}>
            <RecapWorldMapSvg
              locations={summary.locations}
              paletteId={paletteId}
              width={artworkWidth}
              height={worldMapHeight}
              unitSystem={unitSystem}
              isZh={isZh}
              compact={false}
              showFrameGuides
            />
          </View>

          {showReflection && reflectionText.trim().length > 0 ? (
            <View style={[styles.reflectionOverlay, { backgroundColor: palette.cardTint }]}>
              <View style={[styles.reflectionAccentBar, { backgroundColor: palette.accent }]} />
              <Text numberOfLines={2} style={[styles.reflectionOverlayText, { color: palette.ink }]}>
                {reflectionText.trim()}
              </Text>
            </View>
          ) : null}

          <View style={styles.footprintHeroBlock}>
            <Text numberOfLines={1} style={[styles.posterEyebrow, { color: palette.muted }]}>
              {isZh ? '奔跑足迹版图' : 'RUNNING ATLAS'}
            </Text>
            <Text
              numberOfLines={1}
              style={[
                styles.footprintHeadline,
                {
                  color: palette.ink,
                  fontSize: footprintSummary.headline.length > 16 ? 16 : 19,
                },
              ]}
            >
              {footprintSummary.headline}
            </Text>
            <Text numberOfLines={1} style={[styles.footprintSubline, { color: palette.accent }]}>
              {footprintSummary.subline}
            </Text>
          </View>

          <View style={[styles.posterKpiRow, { borderTopColor: palette.hairline }]}>
            <View style={styles.posterKpiCell}>
              <Text numberOfLines={1} style={[styles.posterKpiLabel, { color: palette.muted }]}>
                {isZh ? '总距离' : 'DISTANCE'}
              </Text>
              <Text numberOfLines={1} style={[styles.posterKpiValue, { color: palette.ink }]}>
                {formatDistance(summary.totalDistanceMeters, unitSystem, 1)}
              </Text>
            </View>
            <View style={styles.posterKpiCell}>
              <Text numberOfLines={1} style={[styles.posterKpiLabel, { color: palette.muted }]}>
                {isZh ? '跑步次数' : 'RUNS'}
              </Text>
              <Text numberOfLines={1} style={[styles.posterKpiValue, { color: palette.accent }]}>
                {summary.totalActivities}
              </Text>
            </View>
            <View style={styles.posterKpiCell}>
              <Text numberOfLines={1} style={[styles.posterKpiLabel, { color: palette.muted }]}>
                {isZh ? '运动时间' : 'TIME'}
              </Text>
              <Text numberOfLines={1} style={[styles.posterKpiValue, { color: palette.ink }]}>
                {formatRecapMovingTime(summary.totalMovingSec)}
              </Text>
            </View>
          </View>

          <View style={[styles.posterFooter, { borderTopColor: palette.hairline }]}>
            <View style={styles.posterFooterLeft}>
              <Ionicons name="location-outline" size={11} color={palette.accent} />
              <Text numberOfLines={1} style={[styles.posterFooterText, { color: palette.muted }]}>
                {topPr
                  ? `PR · ${topPr.category} ${formatDuration(topPr.durationSec)}`
                  : `${summary.activeDays} ${isZh ? '活跃日' : 'active days'}`}
              </Text>
            </View>
            <Text style={[styles.posterFooterCount, { color: palette.subtle }]}>
              {summary.gpsActivityCount} GPS
            </Text>
          </View>
        </>
      );
    }

    // 3. Milestone Magazine Template
    if (activeTemplate === 'milestone_magazine') {
      const rhythmHeight = showReflection && reflectionText.trim().length > 0 ? 114 : 138;
      return (
        <>
          {sharedTopBar}

          {/* Editorial Cover Header + Corner Emblem */}
          <View style={styles.magHeroSection}>
            <View style={styles.magHeroLeft}>
              <Text numberOfLines={1} style={[styles.magEyebrow, { color: palette.accent }]}>
                {`${hero.eyebrow} · ${hero.headline}`}
              </Text>
              <View style={styles.magGiantRow}>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.magGiantValue,
                    {
                      color: palette.ink,
                      fontSize: heroDist.value.length >= 6 ? 38 : 44,
                      lineHeight: heroDist.value.length >= 6 ? 42 : 48,
                    },
                  ]}
                >
                  {heroDist.value}
                </Text>
                <Text style={[styles.magGiantUnit, { color: palette.accent }]}>
                  {heroDist.unit}
                </Text>
              </View>
              <Text numberOfLines={1} style={[styles.magSubLine, { color: palette.muted }]}>
                {`${summary.totalActivities} ${isZh ? '次训练' : 'RUNS'} · ${summary.activeDays} ${isZh ? '活跃日' : 'ACTIVE DAYS'}`}
              </Text>
            </View>

            <View
              style={[
                styles.magEmblemBox,
                {
                  backgroundColor: palette.bgElevated,
                  borderColor: palette.hairline,
                },
              ]}
            >
              <RecapHeatmapSvg
                routes={magazineCornerRoutes}
                paletteId={paletteId}
                width={cornerEmblemSize}
                height={cornerEmblemSize}
                totalDistanceMeters={summary.totalDistanceMeters}
                activityCount={summary.totalActivities}
                isZh={isZh}
                showFrameGuides={false}
                overlayMode={overlayMode}
                compact
              />
            </View>
          </View>

          {/* Rhythm Volume Bar Chart */}
          <View style={[styles.magChartBlock, { borderTopColor: palette.hairline }]}>
            <View style={styles.magChartHeader}>
              <Text style={[styles.posterKpiLabel, { color: palette.muted }]}>
                {isZh ? '训练跑量节律 (KM)' : 'VOLUME RHYTHM (KM)'}
              </Text>
              <Text style={[styles.magChartPeakHint, { color: palette.subtle }]}>
                {summary.rhythmBars.length >= 10
                  ? isZh
                    ? '1–12月'
                    : 'JAN–DEC'
                  : hero.compactPeriod}
              </Text>
            </View>
            <RhythmBarsSvg
              bars={summary.rhythmBars}
              paletteId={paletteId}
              width={artworkWidth}
              height={rhythmHeight}
            />
          </View>

          {/* Hairline-divided 2x2 Key Metrics Matrix */}
          <View style={[styles.magMatrix, { borderTopColor: palette.hairline }]}>
            <View style={[styles.magMatrixRow, { borderBottomColor: palette.hairline }]}>
              <View style={[styles.magMatrixCell, { borderRightColor: palette.hairline }]}>
                <Text numberOfLines={1} style={[styles.posterKpiLabel, { color: palette.muted }]}>
                  {isZh ? '运动时间' : 'MOVING TIME'}
                </Text>
                <Text numberOfLines={1} style={[styles.magMatrixValue, { color: palette.ink }]}>
                  {formatRecapMovingTime(summary.totalMovingSec)}
                </Text>
              </View>
              <View style={styles.magMatrixCellRight}>
                <Text numberOfLines={1} style={[styles.posterKpiLabel, { color: palette.muted }]}>
                  {isZh ? '累计爬升' : 'ELEV GAIN'}
                </Text>
                <Text numberOfLines={1} style={[styles.magMatrixValue, { color: palette.ink }]}>
                  +{formatElevation(summary.totalElevationGainMeters, unitSystem)}
                </Text>
              </View>
            </View>

            <View style={styles.magMatrixRow}>
              <View style={[styles.magMatrixCell, { borderRightColor: palette.hairline }]}>
                <Text numberOfLines={1} style={[styles.posterKpiLabel, { color: palette.muted }]}>
                  {isZh ? '最长单次' : 'LONGEST RUN'}
                </Text>
                <Text numberOfLines={1} style={[styles.magMatrixValue, { color: palette.accent }]}>
                  {longestStr}
                </Text>
              </View>
              <View style={styles.magMatrixCellRight}>
                <Text numberOfLines={1} style={[styles.posterKpiLabel, { color: palette.muted }]}>
                  {isZh ? '最佳配速' : 'BEST PACE'}
                </Text>
                <Text numberOfLines={1} style={[styles.magMatrixValue, { color: palette.ink }]}>
                  {bestPaceStr}
                </Text>
              </View>
            </View>
          </View>

          {showReflection && reflectionText.trim().length > 0 ? (
            <View style={[styles.reflectionOverlay, styles.magNoteTight, { backgroundColor: palette.cardTint }]}>
              <View style={[styles.reflectionAccentBar, { backgroundColor: palette.accent }]} />
              <Text numberOfLines={2} style={[styles.reflectionOverlayText, { color: palette.ink }]}>
                {reflectionText.trim()}
              </Text>
            </View>
          ) : null}

          <View style={[styles.posterFooter, { borderTopColor: palette.hairline }]}>
            <View style={styles.posterFooterLeft}>
              {topPr ? (
                <>
                  <Ionicons name="trophy-outline" size={11} color={palette.accent} />
                  <Text numberOfLines={1} style={[styles.posterFooterText, { color: palette.muted }]}>
                    PR · {topPr.category} {formatDuration(topPr.durationSec)}
                  </Text>
                </>
              ) : (
                <Text numberOfLines={1} style={[styles.posterFooterText, { color: palette.muted }]}>
                  {summary.topShoeName ||
                    `${summary.streakWeeks} ${isZh ? '周连跑' : 'wk streak'}`}
                </Text>
              )}
            </View>
            <Text style={[styles.posterFooterCount, { color: palette.subtle }]}>
              {summary.gpsActivityCount === 0
                ? isZh
                  ? '室内数据'
                  : 'INDOOR'
                : `${summary.gpsActivityCount} GPS`}
            </Text>
          </View>
        </>
      );
    }

    // 1. Heatmap Editorial (Default)
    const includedCount = activeHeatmapData.includedRunCount;
    return (
      <>
        {sharedTopBar}

        <View style={styles.posterMapWrap}>
          <RecapHeatmapSvg
            routes={activeHeatmapData.routes}
            paletteId={paletteId}
            width={artworkWidth}
            height={heatmapHeight}
            totalDistanceMeters={summary.totalDistanceMeters}
            activityCount={summary.totalActivities}
            isZh={isZh}
            showFrameGuides
            overlayMode={overlayMode}
          />
        </View>

        {showReflection && reflectionText.trim().length > 0 ? (
          <View style={[styles.reflectionOverlay, { backgroundColor: palette.cardTint }]}>
            <View style={[styles.reflectionAccentBar, { backgroundColor: palette.accent }]} />
            <Text numberOfLines={3} style={[styles.reflectionOverlayText, { color: palette.ink }]}>
              {reflectionText.trim()}
            </Text>
          </View>
        ) : null}

        <View style={styles.posterHeroRow}>
          <View style={[styles.posterHeroLeft, isLongHeadline && styles.posterHeroLeftWide]}>
            <Text numberOfLines={1} style={[styles.posterEyebrow, { color: palette.muted }]}>
              {hero.eyebrow}
            </Text>
            <Text
              numberOfLines={1}
              style={[
                styles.posterHeroHeadline,
                { color: palette.ink, fontSize: heroFontSize, lineHeight: heroFontSize + 5 },
              ]}
            >
              {hero.headline}
            </Text>
          </View>

          <View style={[styles.posterHeroDivider, { backgroundColor: palette.hairline }]} />

          <View style={[styles.posterHeroRight, isLongHeadline && styles.posterHeroRightCompact]}>
            <Text style={[styles.posterActivityCount, { color: palette.accent }]}>
              {summary.totalActivities}
            </Text>
            <Text numberOfLines={1} style={[styles.posterActivitySub, { color: palette.muted }]}>
              {hero.activitySub}
            </Text>
          </View>
        </View>

        <View style={[styles.posterKpiRow, { borderTopColor: palette.hairline }]}>
          <View style={styles.posterKpiCell}>
            <Text numberOfLines={1} style={[styles.posterKpiLabel, { color: palette.muted }]}>
              {isZh ? '总距离' : 'DISTANCE'}
            </Text>
            <Text numberOfLines={1} style={[styles.posterKpiValue, { color: palette.ink }]}>
              {formatDistance(summary.totalDistanceMeters, unitSystem, 1)}
            </Text>
          </View>
          <View style={styles.posterKpiCell}>
            <Text numberOfLines={1} style={[styles.posterKpiLabel, { color: palette.muted }]}>
              {isZh ? '运动时间' : 'TIME'}
            </Text>
            <Text numberOfLines={1} style={[styles.posterKpiValue, { color: palette.ink }]}>
              {formatRecapMovingTime(summary.totalMovingSec)}
            </Text>
          </View>
          <View style={styles.posterKpiCell}>
            <Text numberOfLines={1} style={[styles.posterKpiLabel, { color: palette.muted }]}>
              {isZh ? '爬升' : 'ELEV GAIN'}
            </Text>
            <Text numberOfLines={1} style={[styles.posterKpiValue, { color: palette.ink }]}>
              +{formatElevation(summary.totalElevationGainMeters, unitSystem)}
            </Text>
          </View>
        </View>

        <View style={[styles.posterFooter, { borderTopColor: palette.hairline }]}>
          <View style={styles.posterFooterLeft}>
            {topPr ? (
              <>
                <Ionicons name="trophy-outline" size={11} color={palette.accent} />
                <Text numberOfLines={1} style={[styles.posterFooterText, { color: palette.muted }]}>
                  PR · {topPr.category} {formatDuration(topPr.durationSec)}
                </Text>
              </>
            ) : summary.topShoeName ? (
              <>
                <Ionicons name="footsteps-outline" size={11} color={palette.muted} />
                <Text numberOfLines={1} style={[styles.posterFooterText, { color: palette.muted }]}>
                  {summary.topShoeName}
                </Text>
              </>
            ) : (
              <Text numberOfLines={1} style={[styles.posterFooterText, { color: palette.muted }]}>
                {summary.activeDays} {isZh ? '活跃日' : 'active days'}
              </Text>
            )}
          </View>
          {includedCount > 0 ? (
            <Text style={[styles.posterFooterCount, { color: palette.subtle }]}>
              {overlayMode === 'shape_stack'
                ? `${includedCount} ${isZh ? '条叠加' : 'STACK'}`
                : `${includedCount} GPS`}
            </Text>
          ) : null}
        </View>
      </>
    );
  };

  const posterPreview = (
    <View style={[styles.posterCenterWrap, isWide && styles.posterCenterWrapWide]}>
      <View
        ref={posterCaptureRef}
        collapsable={false}
        testID="recap-poster-card"
        style={[
          styles.posterCard,
          activeTemplate === 'minimal_postcard' && styles.posterCardPostcard,
          {
            width: posterWidth,
            height: posterHeight,
            backgroundColor: palette.bg,
            borderColor: palette.hairline,
          },
        ]}
      >
        {renderPosterInner()}
      </View>
    </View>
  );

  const controlsAndActions = (
    <View style={[styles.controlsStack, isWide && styles.controlsStackWide]}>
      {overlayModeControl}

      {/* 4 Palette Swatches */}
      <View style={styles.controlGroup}>
        <Text style={[styles.controlLabel, { color: colors.textMuted }]}>
          {isZh ? '海报配色' : 'PALETTE'}
        </Text>
        <View style={styles.swatchRow}>
          {RECAP_POSTER_PALETTE_LIST.map((item) => {
            const active = paletteId === item.id;
            return (
              <Pressable
                key={item.id}
                testID={`recap-palette-${item.id}`}
                onPress={() => setPaletteId(item.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={isZh ? item.labelZh : item.labelEn}
                style={[
                  styles.swatchBtn,
                  {
                    borderRadius: chipRadius,
                    backgroundColor: active ? colors.surfaceMuted : 'transparent',
                    borderColor: active ? colors.textPrimary : hairlineColor,
                    borderWidth: active ? 1.5 : StyleSheet.hairlineWidth,
                  },
                ]}
              >
                <View
                  style={[
                    styles.swatchChip,
                    {
                      backgroundColor: item.bg,
                      borderColor: item.isLight
                        ? 'rgba(20,24,32,0.16)'
                        : 'rgba(255,255,255,0.14)',
                    },
                  ]}
                >
                  <View style={[styles.swatchDot, { backgroundColor: item.accent }]} />
                  {active ? (
                    <Ionicons
                      name="checkmark"
                      size={11}
                      color={item.isLight ? '#141820' : '#FFFFFF'}
                    />
                  ) : null}
                </View>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.swatchLabel,
                    {
                      color: active ? colors.textPrimary : colors.textSecondary,
                      fontWeight: active ? '600' : '500',
                    },
                  ]}
                >
                  {isZh ? item.labelZh : item.labelEn}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Reflection Note Toggle + Input */}
      <View style={styles.controlGroup}>
        <View style={styles.toggleRow}>
          <View style={styles.toggleLabelWrap}>
            <Ionicons name="chatbox-ellipses-outline" size={15} color={colors.textSecondary} />
            <Text style={[styles.toggleLabel, { color: colors.textPrimary }]}>
              {isZh ? '显示个人感言' : 'Reflection Note'}
            </Text>
          </View>
          <ToggleSwitch
            value={showReflection}
            onValueChange={setShowReflection}
            accessibilityLabel={isZh ? '显示个人感言' : 'Reflection Note'}
          />
        </View>

        {showReflection ? (
          <TextInput
            value={reflectionText}
            onChangeText={setReflectionText}
            placeholder={
              isZh ? '写下这一段跑程的感受…' : 'Add a personal reflection for this recap…'
            }
            placeholderTextColor={colors.textMuted}
            multiline
            maxLength={140}
            style={[
              styles.reflectionInput,
              isWide && styles.reflectionInputWide,
              {
                backgroundColor: colors.surfaceMuted,
                color: colors.textPrimary,
                borderRadius: controlRadius,
              },
            ]}
          />
        ) : null}
      </View>

      {/* Feedback Banner */}
      {statusFeedback ? (
        <View
          style={[
            styles.feedbackRow,
            { backgroundColor: colors.emeraldSoft, borderRadius: controlRadius },
          ]}
        >
          <Ionicons name="checkmark-circle" size={15} color={colors.emerald} />
          <Text style={[styles.feedbackText, { color: colors.emerald }]}>
            {statusFeedback}
          </Text>
        </View>
      ) : null}

      {/* Export & Copy Actions */}
      <View style={[styles.actionsStack, isWide && styles.actionsStackWide]}>
        <Pressable
          disabled={isExportingPng}
          onPress={() => void handleExportPngOrShare()}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: pressed ? colors.accentPressed : colors.accent,
              borderRadius: controlRadius,
              opacity: isExportingPng ? 0.68 : 1,
            },
          ]}
        >
          <Ionicons name="share-outline" size={17} color={colors.accentText} />
          <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
            {isExportingPng
              ? isZh
                ? '正在生成高清 PNG…'
                : 'Rendering PNG…'
              : Platform.OS === 'web'
                ? isZh
                  ? '导出高清海报 PNG'
                  : 'Export Poster PNG'
                : canNativePngExport
                  ? isZh
                    ? '分享高清海报 PNG'
                    : 'Share Poster PNG'
                  : isZh
                    ? '分享海报'
                    : 'Share Poster'}
          </Text>
        </Pressable>

        <View style={styles.secondaryActionRow}>
          {canNativePngExport ? (
            <Pressable
              disabled={isExportingPng}
              onPress={() => void handleSavePngToGallery()}
              style={({ pressed }) => [
                styles.secondaryBtn,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: controlRadius,
                  opacity: isExportingPng ? 0.56 : pressed ? 0.72 : 1,
                },
              ]}
            >
              <Ionicons name="download-outline" size={14} color={colors.textPrimary} />
              <Text
                numberOfLines={1}
                style={[styles.secondaryBtnText, { color: colors.textPrimary }]}
              >
                {isZh ? '存相册' : 'Gallery'}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => void handleExportSvg()}
            style={({ pressed }) => [
              styles.secondaryBtn,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: controlRadius,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Ionicons name="code-slash-outline" size={14} color={colors.textPrimary} />
            <Text
              numberOfLines={1}
              style={[styles.secondaryBtnText, { color: colors.textPrimary }]}
            >
              {isZh ? '导出 SVG' : canNativePngExport ? 'SVG' : 'Export SVG'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => void handleCopySummary()}
            style={({ pressed }) => [
              styles.secondaryBtn,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: controlRadius,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Ionicons name="copy-outline" size={14} color={colors.textPrimary} />
            <Text
              numberOfLines={1}
              style={[styles.secondaryBtnText, { color: colors.textPrimary }]}
            >
              {isZh ? '复制文案' : canNativePngExport ? 'Copy' : 'Copy Text'}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType={isWide ? 'fade' : 'slide'}
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.backdrop,
          isWide && styles.backdropWide,
          { backgroundColor: colors.overlay },
        ]}
      >
        <View
          style={[
            surface.cardStyle,
            styles.sheet,
            isWide && styles.sheetWide,
            { backgroundColor: colors.surface },
          ]}
        >
          {/* Header */}
          <View
            style={[
              styles.header,
              isWide && styles.headerWide,
              { borderBottomColor: hairlineColor },
            ]}
          >
            <View style={styles.headerTitleGroup}>
              <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
                {isZh ? '运动总结海报工坊' : 'Recap Poster Studio'}
              </Text>
              <Text style={[styles.headerSubtitle, { color: colors.textMuted }]}>
                {isZh
                  ? '4 款场景模板 · 离线足迹地图 · 1080×1920 导出'
                  : '4 adaptive templates · Offline pin atlas · 1080×1920'}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={8}
              accessibilityLabel={isZh ? '关闭' : 'Close'}
              style={[
                styles.closeBtn,
                { backgroundColor: colors.surfaceMuted, borderRadius: controlRadius },
              ]}
            >
              <Ionicons name="close" size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          <ScrollView
            contentContainerStyle={isWide ? styles.bodyWide : styles.body}
            showsVerticalScrollIndicator={false}
          >
            {isWide ? (
              <View style={styles.wideColumns}>
                {posterPreview}
                <View style={styles.wideRightPane}>
                  {periodAndStepper}
                  {templateSelector}
                  {controlsAndActions}
                </View>
              </View>
            ) : (
              <>
                {periodAndStepper}
                {templateSelector}
                {posterPreview}
                {controlsAndActions}
              </>
            )}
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
  },
  backdropWide: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  sheet: {
    maxHeight: '94%',
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    overflow: 'hidden',
    padding: 0,
  },
  sheetWide: {
    width: '100%',
    maxWidth: 792,
    maxHeight: '92%',
    borderRadius: 20,
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 20,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerWide: {
    paddingHorizontal: 24,
    paddingVertical: 14,
  },
  headerTitleGroup: {
    gap: 2,
    flexShrink: 1,
  },
  headerTitle: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
  },
  headerSubtitle: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
  },
  closeBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    padding: 16,
    gap: 12,
    paddingBottom: 24,
  },
  bodyWide: {
    padding: 20,
  },
  wideColumns: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 24,
  },
  wideRightPane: {
    flex: 1,
    gap: 12,
    justifyContent: 'space-between',
  },
  controlsStack: {
    gap: 12,
  },
  controlsStackWide: {
    flex: 1,
    gap: 12,
  },
  controlGroup: {
    gap: 6,
  },
  controlHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  controlLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
    letterSpacing: 0.8,
  },
  controlHint: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '400',
  },
  segmentTrack: {
    flexDirection: 'row',
    height: 36,
    padding: 3,
    gap: 2,
  },
  overlayTrack: {
    flexDirection: 'row',
    height: 34,
    padding: 3,
    gap: 2,
  },
  segmentBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    shadowColor: '#000',
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  segmentText: {
    fontSize: 11.5,
    lineHeight: 15,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  stepperBtn: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    minWidth: 72,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  templateRow: {
    flexDirection: 'row',
    gap: 6,
  },
  templateChip: {
    flex: 1,
    paddingHorizontal: 8,
    paddingVertical: 7,
    gap: 4,
  },
  templateChipTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 15,
  },
  recBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
  },
  recDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  recText: {
    fontSize: 8.5,
    lineHeight: 10,
    fontWeight: '700',
  },
  templateLabel: {
    fontSize: 11,
    lineHeight: 14,
  },
  outlierCallout: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 8,
  },
  outlierTextRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 1,
  },
  outlierInfoText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    flexShrink: 1,
  },
  outlierActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  outlierLinkBtn: {
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  outlierLinkText: {
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: '600',
  },
  posterCenterWrap: {
    alignItems: 'center',
    paddingVertical: 2,
  },
  posterCenterWrapWide: {
    paddingVertical: 0,
    justifyContent: 'center',
  },
  posterCard: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 12,
    justifyContent: 'space-between',
    shadowColor: '#000000',
    shadowOpacity: 0.22,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  posterCardPostcard: {
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  posterTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  posterBrandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  posterBrandMark: {
    width: 6,
    height: 6,
    borderRadius: 2,
  },
  posterBrandText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  posterTopTag: {
    fontSize: 9,
    lineHeight: 12,
    fontWeight: '600',
    letterSpacing: 0.9,
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
    textAlign: 'right',
  },
  posterMapWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 6,
  },
  reflectionOverlay: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
    gap: 7,
    marginBottom: 8,
  },
  reflectionAccentBar: {
    width: 2,
    borderRadius: 1,
  },
  reflectionOverlayText: {
    flex: 1,
    fontSize: 10,
    lineHeight: 13.5,
    fontWeight: '500',
  },
  posterHeroRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 10,
    paddingBottom: 8,
  },
  posterHeroLeft: {
    flex: 1.25,
    gap: 2,
  },
  posterHeroLeftWide: {
    flex: 1.42,
  },
  posterEyebrow: {
    fontSize: 8.5,
    lineHeight: 11,
    fontWeight: '700',
    letterSpacing: 1.3,
  },
  posterHeroHeadline: {
    fontWeight: '900',
    letterSpacing: -0.8,
    fontVariant: ['tabular-nums'],
  },
  posterHeroDivider: {
    width: StyleSheet.hairlineWidth,
    height: 34,
    marginBottom: 2,
  },
  posterHeroRight: {
    flex: 0.9,
    gap: 2,
  },
  posterHeroRightCompact: {
    flex: 0.82,
  },
  posterActivityCount: {
    fontSize: 23,
    lineHeight: 25,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  posterActivitySub: {
    fontSize: 8,
    lineHeight: 10.5,
    fontWeight: '600',
    letterSpacing: 0.5,
  },
  footprintHeroBlock: {
    gap: 2,
    paddingBottom: 8,
  },
  footprintHeadline: {
    fontWeight: '900',
    letterSpacing: -0.4,
    fontVariant: ['tabular-nums'],
  },
  footprintSubline: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
  },
  posterKpiRow: {
    flexDirection: 'row',
    paddingTop: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  posterKpiCell: {
    flex: 1,
    gap: 2,
  },
  posterKpiLabel: {
    fontSize: 7.5,
    lineHeight: 10,
    fontWeight: '600',
    letterSpacing: 0.7,
  },
  posterKpiValue: {
    fontSize: 12,
    lineHeight: 15.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  posterFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
    paddingTop: 7,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  posterFooterLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  posterFooterText: {
    fontSize: 9,
    lineHeight: 12,
    fontWeight: '500',
    flexShrink: 1,
  },
  posterFooterCount: {
    fontSize: 8.5,
    lineHeight: 12,
    fontWeight: '600',
    letterSpacing: 0.6,
    fontVariant: ['tabular-nums'],
  },
  // Magazine template styles
  magHeroSection: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingTop: 8,
    paddingBottom: 8,
  },
  magHeroLeft: {
    flex: 1,
    gap: 2,
  },
  magEyebrow: {
    fontSize: 8.5,
    lineHeight: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  magGiantRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 5,
  },
  magGiantValue: {
    fontWeight: '900',
    letterSpacing: -1.6,
    fontVariant: ['tabular-nums'],
  },
  magGiantUnit: {
    fontSize: 12,
    lineHeight: 15,
    fontWeight: '800',
    letterSpacing: 1,
  },
  magSubLine: {
    fontSize: 9,
    lineHeight: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  magEmblemBox: {
    width: 64,
    height: 64,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  magChartBlock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
    paddingBottom: 6,
    gap: 6,
  },
  magChartHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  magChartPeakHint: {
    fontSize: 8,
    lineHeight: 10,
    fontWeight: '600',
    letterSpacing: 0.6,
    fontVariant: ['tabular-nums'],
  },
  magMatrix: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  magMatrixRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'transparent',
  },
  magMatrixCell: {
    flex: 1,
    paddingVertical: 8,
    paddingRight: 8,
    borderRightWidth: StyleSheet.hairlineWidth,
    gap: 2,
  },
  magMatrixCellRight: {
    flex: 1,
    paddingVertical: 8,
    paddingLeft: 10,
    gap: 2,
  },
  magMatrixValue: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  magNoteTight: {
    marginTop: 6,
    marginBottom: 0,
  },
  // Postcard template styles
  postcardMatte: {
    flex: 1,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 12,
    justifyContent: 'space-between',
  },
  postcardTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  postcardEyebrow: {
    fontSize: 8.5,
    lineHeight: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
  },
  postcardTag: {
    fontSize: 8.5,
    lineHeight: 11,
    fontWeight: '600',
    letterSpacing: 0.9,
    fontVariant: ['tabular-nums'],
  },
  postcardArtWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
  },
  postcardQuoteSection: {
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 6,
  },
  postcardRule: {
    width: 28,
    height: 2,
    borderRadius: 1,
  },
  postcardQuoteText: {
    fontSize: 13.5,
    lineHeight: 20,
    fontWeight: '600',
    textAlign: 'center',
  },
  postcardSubMeta: {
    fontSize: 9,
    lineHeight: 12,
    fontWeight: '600',
    letterSpacing: 1,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  postcardFooter: {
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  postcardFooterText: {
    fontSize: 9,
    lineHeight: 12,
    fontWeight: '600',
    letterSpacing: 0.6,
    fontVariant: ['tabular-nums'],
  },
  // Palette & Reflection controls
  swatchRow: {
    flexDirection: 'row',
    gap: 6,
  },
  swatchBtn: {
    flex: 1,
    padding: 5,
    alignItems: 'center',
    gap: 5,
  },
  swatchChip: {
    width: '100%',
    height: 22,
    borderRadius: 5,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  swatchDot: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
  swatchLabel: {
    fontSize: 10.5,
    lineHeight: 13,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 32,
  },
  toggleLabelWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  toggleLabel: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: '500',
  },
  reflectionInput: {
    minHeight: 54,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12.5,
    lineHeight: 17,
    textAlignVertical: 'top',
  },
  reflectionInputWide: {
    minHeight: 60,
  },
  feedbackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 10,
  },
  feedbackText: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: '600',
  },
  actionsStack: {
    gap: 8,
    marginTop: 2,
  },
  actionsStackWide: {
    marginTop: 'auto',
  },
  primaryBtn: {
    height: 42,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primaryBtnText: {
    fontSize: 13.5,
    lineHeight: 17,
    fontWeight: '700',
  },
  secondaryActionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  secondaryBtnText: {
    fontSize: 12,
    lineHeight: 15,
    fontWeight: '600',
  },
});
