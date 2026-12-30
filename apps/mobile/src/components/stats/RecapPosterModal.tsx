import React, { useEffect, useMemo, useState } from 'react';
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
import { Ionicons } from '@expo/vector-icons';
import {
  buildRecapSummary,
  escapeXml,
  formatDistance,
  formatDuration,
  projectSuperimposedRoutes,
  type ActivityRecord,
  type RecapPeriodType,
  type RecapSummary,
  type UnitSystem,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { ToggleSwitch } from '../common/ToggleSwitch';
import {
  RECAP_POSTER_PALETTE_LIST,
  RECAP_POSTER_PALETTES,
  RecapHeatmapSvg,
  buildRecapHeatmapSvgInnerMarkup,
  type RecapPosterPaletteId,
} from './RecapHeatmapSvg';
import {
  copyTextToClipboard,
  exportOrShareTextFile,
  formatElevation,
  sanitizeFilenameSegment,
} from './statsHelpers';

export interface RecapPosterModalProps {
  visible: boolean;
  initialPeriod?: RecapPeriodType;
  onClose: () => void;
}

type UiRecapPeriod = 'week' | 'month' | 'year' | 'milestone';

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

function normalizeUiPeriod(raw?: RecapPeriodType): UiRecapPeriod {
  if (raw === 'week' || raw === 'month' || raw === 'year' || raw === 'milestone') {
    return raw;
  }
  return 'year';
}

function formatRecapMovingTime(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (hours >= 100) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  return formatDuration(safe);
}

function getHeroMeta(params: {
  summary: RecapSummary;
  period: UiRecapPeriod;
  year: number;
  month: number;
  isZh: boolean;
}): { eyebrow: string; headline: string; topTag: string; activitySub: string } {
  const { summary, period, year, month, isZh } = params;
  const monthLabel = MONTH_ABBR[(month - 1) % 12] ?? 'DEC';
  const rangePart = summary.periodRangeLabel.trim();

  if (period === 'year') {
    return {
      eyebrow: isZh ? '年度运动总结' : 'YEAR IN SPORT',
      headline: String(summary.year ?? year),
      topTag: `${summary.year ?? year} · RECAP`,
      activitySub: isZh
        ? `次运动${rangePart ? ` · ${rangePart}` : ''}`
        : `ACTIVITIES${rangePart ? ` · ${rangePart}` : ''}`,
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
    };
  }

  // milestone
  const kmRounded = Math.round(summary.totalDistanceMeters / 1000);
  return {
    eyebrow: isZh ? '累计里程碑' : 'MILESTONE',
    headline: kmRounded >= 1000 ? `${kmRounded.toLocaleString()} KM` : `${kmRounded} KM`,
    topTag: rangePart || (isZh ? '生涯汇总' : 'ALL-TIME'),
    activitySub: isZh
      ? `次运动 · ${summary.streakWeeks} 周连跑`
      : `ACTIVITIES · ${summary.streakWeeks} WK STREAK`,
  };
}

function wrapNoteLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const hasCjk = /[\u4e00-\u9fff]/.test(clean);

  if (hasCjk) {
    const out: string[] = [];
    let cursor = 0;
    while (cursor < clean.length && out.length < maxLines) {
      let end = Math.min(clean.length, cursor + maxCharsPerLine);
      if (out.length === maxLines - 1 && end < clean.length) {
        out.push(`${clean.slice(cursor, end - 1)}…`);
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
        const remaining = word.length > maxCharsPerLine ? `${word.slice(0, maxCharsPerLine - 1)}…` : word;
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
    const d = a.startedAt.slice(0, 10);
    return d >= start && d <= end;
  });
}

function buildStandaloneRecapPosterSvg(params: {
  summary: RecapSummary;
  period: UiRecapPeriod;
  year: number;
  month: number;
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
  const mapX = 28;
  const mapY = 82;
  const mapW = W - mapX * 2;
  const mapH = showReflection && reflectionText.trim().length > 0 ? 452 : 536;

  const periodActivities = filterActivitiesForSummary(activities, summary);
  const exportRoutes = projectSuperimposedRoutes(periodActivities, mapW, mapH, 24);
  const heatmapMarkup = buildRecapHeatmapSvgInnerMarkup({
    routes: exportRoutes,
    paletteId,
    viewBoxWidth: mapW,
    viewBoxHeight: mapH,
    totalDistanceMeters: summary.totalDistanceMeters,
    activityCount: summary.totalActivities,
    isZh,
    showFrameGuides: true,
    strokeScale: 1.35,
  });

  const hero = getHeroMeta({ summary, period, year, month, isZh });
  const distStr = formatDistance(summary.totalDistanceMeters, unitSystem, 1);
  const timeStr = formatRecapMovingTime(summary.totalMovingSec);
  const elevStr = `+${formatElevation(summary.totalElevationGainMeters, unitSystem)}`;

  const noteLines =
    showReflection && reflectionText.trim().length > 0
      ? wrapNoteLines(reflectionText, /[\u4e00-\u9fff]/.test(reflectionText) ? 24 : 44, 3)
      : [];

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
  const topPr = summary.prHighlights[0];
  const footerLeft = topPr
    ? `PR · ${topPr.category} ${formatDuration(topPr.durationSec)}`
    : summary.topShoeName
      ? summary.topShoeName
      : `${summary.activeDays} ${isZh ? '活跃日' : 'ACTIVE DAYS'}`;
  const footerRight = summary.gpsActivityCount > 0
    ? `${summary.gpsActivityCount} ${isZh ? '条 GPS 轨迹叠加' : 'GPS ROUTES OVERLAID'}`
    : isZh
      ? 'OPENRUNNER 运动档案'
      : 'OPENRUNNER ARCHIVE';

  const heroHeadlineSize =
    hero.headline.length >= 11 ? 34 : hero.headline.length >= 9 ? 40 : hero.headline.length >= 6 ? 48 : 56;
  const colW = (W - padX * 2) / 3;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `  <rect width="${W}" height="${H}" rx="28" fill="${palette.bg}" />`,
    `  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="27.5" fill="none" stroke="${palette.hairline}" stroke-width="1" />`,
    // Top bar
    `  <rect x="${padX}" y="38" width="8" height="8" rx="2" fill="${palette.accent}" />`,
    `  <text x="${padX + 16}" y="47" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="800" letter-spacing="0.4" fill="${palette.ink}">openRunner</text>`,
    `  <text x="${W - padX}" y="46" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="12" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${escapeXml(hero.topTag)}</text>`,
    `  <line x1="${padX}" y1="64" x2="${W - padX}" y2="64" stroke="${palette.hairline}" stroke-width="1" />`,
    // Heatmap centerpiece
    `  <g transform="translate(${mapX}, ${mapY})">`,
    heatmapMarkup,
    `  </g>`,
    // Optional personal reflection note
    noteXml,
    // Hero typography row
    `  <text x="${padX}" y="${heroTopY + 12}" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="700" letter-spacing="2" fill="${palette.muted}">${escapeXml(hero.eyebrow)}</text>`,
    `  <text x="${padX}" y="${heroTopY + 64}" font-family="system-ui, -apple-system, 'Arial Narrow', sans-serif" font-size="${heroHeadlineSize}" font-weight="900" letter-spacing="-1" fill="${palette.ink}">${escapeXml(hero.headline)}</text>`,
    `  <line x1="336" y1="${heroTopY + 6}" x2="336" y2="${heroTopY + 68}" stroke="${palette.hairline}" stroke-width="1" />`,
    `  <text x="356" y="${heroTopY + 42}" font-family="system-ui, -apple-system, sans-serif" font-size="40" font-weight="900" fill="${palette.accent}">${summary.totalActivities}</text>`,
    `  <text x="356" y="${heroTopY + 64}" font-family="ui-monospace, Menlo, monospace" font-size="10.5" font-weight="600" letter-spacing="1" fill="${palette.muted}">${escapeXml(hero.activitySub.slice(0, 26))}</text>`,
    // Horizontal divider + 3 KPI columns
    `  <line x1="${padX}" y1="${dividerY}" x2="${W - padX}" y2="${dividerY}" stroke="${palette.hairline}" stroke-width="1" />`,
    `  <text x="${padX}" y="${kpiY}" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '总距离' : 'TOTAL DISTANCE'}</text>`,
    `  <text x="${padX}" y="${kpiY + 30}" font-family="ui-monospace, Menlo, monospace" font-size="23" font-weight="800" fill="${palette.ink}">${escapeXml(distStr)}</text>`,
    `  <text x="${padX + colW}" y="${kpiY}" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '运动时间' : 'MOVING TIME'}</text>`,
    `  <text x="${padX + colW}" y="${kpiY + 30}" font-family="ui-monospace, Menlo, monospace" font-size="23" font-weight="800" fill="${palette.ink}">${escapeXml(timeStr)}</text>`,
    `  <text x="${padX + colW * 2}" y="${kpiY}" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" letter-spacing="1.4" fill="${palette.muted}">${isZh ? '累计爬升' : 'ELEVATION GAIN'}</text>`,
    `  <text x="${padX + colW * 2}" y="${kpiY + 30}" font-family="ui-monospace, Menlo, monospace" font-size="23" font-weight="800" fill="${palette.ink}">${escapeXml(elevStr)}</text>`,
    // Footer strip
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
  const { activities, prs, shoes, profile, activePlan, unitSystem, locale, theme } = useApp();
  const { colors, surface, skinId, mode } = theme;
  const { width: windowWidth } = useWindowDimensions();
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const controlRadius = isZine || isChrono ? 6 : 10;
  const innerRadius = Math.max(4, controlRadius - 3);
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  const latestActivityDate = useMemo(() => {
    let best = '';
    for (const a of activities) {
      const d = a.startedAt.slice(0, 10);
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

  const [period, setPeriod] = useState<UiRecapPeriod>(() => normalizeUiPeriod(initialPeriod));
  const [selectedYear, setSelectedYear] = useState<number>(defaultYear);
  const [selectedMonth, setSelectedMonth] = useState<number>(defaultMonth);
  const [paletteId, setPaletteId] = useState<RecapPosterPaletteId>('olive_neon');
  const [showReflection, setShowReflection] = useState<boolean>(true);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setPeriod(normalizeUiPeriod(initialPeriod));
      setSelectedYear(defaultYear);
      setSelectedMonth(defaultMonth);
    }
  }, [visible, initialPeriod, defaultYear, defaultMonth]);

  const isWide = windowWidth >= 768;

  // Fit editorial 9:16 card comfortably inside both mobile (390x844) and desktop (1280x800) viewports
  const posterWidth = isWide ? 316 : Math.min(312, Math.max(252, windowWidth - 64));
  const posterHeight = Math.round(posterWidth * (16 / 9));
  const heatmapWidth = posterWidth - 32;
  const heatmapHeight = Math.round(posterHeight * (showReflection ? 0.44 : 0.52));

  const summary = useMemo(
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
        heatmapWidth,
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
      heatmapWidth,
      heatmapHeight,
    ],
  );

  const palette = RECAP_POSTER_PALETTES[paletteId];
  const hero = useMemo(
    () => getHeroMeta({ summary, period, year: selectedYear, month: selectedMonth, isZh }),
    [summary, period, selectedYear, selectedMonth, isZh],
  );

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
      const nextM = ((total % 12) + 12) % 12 + 1;
      setSelectedYear(nextY);
      setSelectedMonth(nextM);
    }
  };

  const handleExportPoster = async () => {
    const svg = buildStandaloneRecapPosterSvg({
      summary,
      period,
      year: selectedYear,
      month: selectedMonth,
      paletteId,
      unitSystem,
      isZh,
      showReflection,
      reflectionText,
      activities,
    });
    const baseName = `openrunner-recap-${sanitizeFilenameSegment(summary.id)}-${paletteId}`;

    if (Platform.OS === 'web') {
      const pngName = `${baseName}.png`;
      const ok = await tryDownloadPngOnWeb(svg, 540, 960, pngName);
      if (ok) {
        showNotice(isZh ? `已导出 ${pngName}` : `Exported ${pngName}`);
        return;
      }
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
        : res.method === 'share'
          ? isZh
            ? '已打开分享面板'
            : 'Opened share sheet'
          : isZh
            ? '已复制'
            : 'Copied',
    );
  };

  const handleCopySummary = async () => {
    const lines = [
      `openRunner · ${hero.eyebrow} (${hero.headline})`,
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

  const periodOptions: Array<{ id: UiRecapPeriod; label: string }> = [
    { id: 'week', label: isZh ? '本周' : 'Week' },
    { id: 'month', label: isZh ? '本月' : 'Month' },
    { id: 'year', label: isZh ? '年度' : 'Year' },
    { id: 'milestone', label: isZh ? '里程碑' : 'Milestone' },
  ];

  const topPr = summary.prHighlights[0];
  const hasFooterInfo = Boolean(topPr || summary.topShoeName);
  const isLongHeadline = hero.headline.length >= 9;
  const heroFontSize =
    hero.headline.length >= 11
      ? 17
      : hero.headline.length >= 9
        ? 21
        : hero.headline.length >= 6
          ? 26
          : 32;

  const periodAndStepper = (
    <View style={styles.controlGroup}>
      {/* Period Segmented Switcher */}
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

      {/* Compact Year / Month Stepper */}
      {period === 'year' || period === 'month' ? (
        <View style={styles.stepperRow}>
          <Pressable
            onPress={() => handleStep(-1)}
            accessibilityLabel={isZh ? '上一期' : 'Previous period'}
            style={[
              styles.stepperBtn,
              { backgroundColor: colors.surfaceMuted, borderRadius: 8 },
            ]}
          >
            <Ionicons name="chevron-back" size={16} color={colors.textPrimary} />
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
              { backgroundColor: colors.surfaceMuted, borderRadius: 8 },
            ]}
          >
            <Ionicons name="chevron-forward" size={16} color={colors.textPrimary} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  const posterPreview = (
    <View style={[styles.posterCenterWrap, isWide && styles.posterCenterWrapWide]}>
      <View
        testID="recap-poster-card"
        style={[
          styles.posterCard,
          {
            width: posterWidth,
            minHeight: posterHeight,
            backgroundColor: palette.bg,
            borderColor: palette.hairline,
          },
        ]}
      >
        {/* Top bar */}
        <View style={[styles.posterTopBar, { borderBottomColor: palette.hairline }]}>
          <View style={styles.posterBrandRow}>
            <View
              style={[
                styles.posterBrandMark,
                { backgroundColor: palette.accent },
              ]}
            />
            <Text style={[styles.posterBrandText, { color: palette.ink }]}>
              openRunner
            </Text>
          </View>
          <Text style={[styles.posterTopTag, { color: palette.muted }]}>
            {hero.topTag}
          </Text>
        </View>

        {/* Multi-Route Heatmap Centerpiece */}
        <View style={styles.posterMapWrap}>
          <RecapHeatmapSvg
            routes={summary.heatmapRoutes}
            paletteId={paletteId}
            width={heatmapWidth}
            height={heatmapHeight}
            totalDistanceMeters={summary.totalDistanceMeters}
            activityCount={summary.totalActivities}
            isZh={isZh}
            showFrameGuides
          />
        </View>

        {/* Optional Reflection Quote Overlay */}
        {showReflection && reflectionText.trim().length > 0 ? (
          <View
            style={[
              styles.reflectionOverlay,
              { backgroundColor: palette.cardTint },
            ]}
          >
            <View
              style={[
                styles.reflectionAccentBar,
                { backgroundColor: palette.accent },
              ]}
            />
            <Text
              numberOfLines={3}
              style={[styles.reflectionOverlayText, { color: palette.ink }]}
            >
              {reflectionText.trim()}
            </Text>
          </View>
        ) : null}

        {/* Hero Typography Row */}
        <View style={styles.posterHeroRow}>
          <View style={[styles.posterHeroLeft, isLongHeadline && styles.posterHeroLeftWide]}>
            <Text numberOfLines={1} style={[styles.posterEyebrow, { color: palette.muted }]}>
              {hero.eyebrow}
            </Text>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[
                styles.posterHeroHeadline,
                { color: palette.ink, fontSize: heroFontSize, lineHeight: heroFontSize + 5 },
              ]}
            >
              {hero.headline}
            </Text>
          </View>

          <View
            style={[
              styles.posterHeroDivider,
              { backgroundColor: palette.hairline },
            ]}
          />

          <View style={[styles.posterHeroRight, isLongHeadline && styles.posterHeroRightCompact]}>
            <Text style={[styles.posterActivityCount, { color: palette.accent }]}>
              {summary.totalActivities}
            </Text>
            <Text numberOfLines={1} style={[styles.posterActivitySub, { color: palette.muted }]}>
              {hero.activitySub}
            </Text>
          </View>
        </View>

        {/* Hairline Horizontal Divider + 3 Tabular KPI Columns */}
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

        {/* Optional Subtle Footer Strip */}
        {hasFooterInfo || summary.gpsActivityCount > 0 ? (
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
            {summary.gpsActivityCount > 0 ? (
              <Text style={[styles.posterFooterCount, { color: palette.subtle }]}>
                {summary.gpsActivityCount} GPS
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );

  const controlsAndActions = (
    <View style={[styles.controlsStack, isWide && styles.controlsStackWide]}>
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
                onPress={() => setPaletteId(item.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={isZh ? item.labelZh : item.labelEn}
                style={[
                  styles.swatchBtn,
                  {
                    borderRadius: 10,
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
                      borderColor: item.isLight ? 'rgba(20,24,32,0.16)' : 'rgba(255,255,255,0.14)',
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

      {/* Show/Hide Reflection Note Toggle + Editable TextInput */}
      <View style={styles.controlGroup}>
        <View style={styles.toggleRow}>
          <View style={styles.toggleLabelWrap}>
            <Ionicons name="chatbox-ellipses-outline" size={15} color={colors.textSecondary} />
            <Text style={[styles.toggleLabel, { color: colors.textPrimary }]}>
              {isZh ? '显示个人感言' : 'Show Reflection Note'}
            </Text>
          </View>
          <ToggleSwitch
            value={showReflection}
            onValueChange={setShowReflection}
            accessibilityLabel={isZh ? '显示个人感言' : 'Show Reflection Note'}
          />
        </View>

        {showReflection ? (
          <TextInput
            value={reflectionText}
            onChangeText={setReflectionText}
            placeholder={isZh ? '写下这一段跑程的感受…' : 'Add a personal reflection for this recap…'}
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
          <Ionicons name="checkmark-circle" size={16} color={colors.emerald} />
          <Text style={[styles.feedbackText, { color: colors.emerald }]}>
            {statusFeedback}
          </Text>
        </View>
      ) : null}

      {/* Actions */}
      <View style={[styles.actionsStack, isWide && styles.actionsStackWide]}>
        <Pressable
          onPress={() => void handleExportPoster()}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: pressed ? colors.accentPressed : colors.accent,
              borderRadius: controlRadius,
            },
          ]}
        >
          <Ionicons name="share-outline" size={18} color={colors.accentText} />
          <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
            {Platform.OS === 'web'
              ? isZh
                ? '导出高清海报 PNG'
                : 'Export Poster PNG'
              : isZh
                ? '分享海报'
                : 'Share Poster'}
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
          <Ionicons name="copy-outline" size={15} color={colors.textPrimary} />
          <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
            {isZh ? '复制总结文案' : 'Copy Summary Text'}
          </Text>
        </Pressable>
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
                {isZh ? '运动总结海报' : 'Recap Poster'}
              </Text>
              <Text style={[styles.headerSubtitle, { color: colors.textMuted }]}>
                {isZh ? '多轨迹热力叠加 · 9:16 导出' : 'Route heatmap · 9:16 export'}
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
                  {controlsAndActions}
                </View>
              </View>
            ) : (
              <>
                {periodAndStepper}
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
    maxWidth: 740,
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
    paddingVertical: 16,
  },
  headerTitleGroup: {
    gap: 2,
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
    padding: 24,
  },
  wideColumns: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 24,
  },
  wideRightPane: {
    flex: 1,
    gap: 16,
    justifyContent: 'space-between',
  },
  controlsStack: {
    gap: 12,
  },
  controlsStackWide: {
    flex: 1,
    gap: 16,
  },
  segmentTrack: {
    flexDirection: 'row',
    height: 38,
    padding: 3,
    gap: 2,
  },
  segmentBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  segmentText: {
    fontSize: 12,
    lineHeight: 16,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  stepperBtn: {
    width: 32,
    height: 32,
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
  posterCenterWrap: {
    alignItems: 'center',
    paddingVertical: 4,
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
    paddingTop: 16,
    paddingBottom: 14,
    justifyContent: 'space-between',
    shadowColor: '#000000',
    shadowOpacity: 0.22,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  posterTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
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
    fontSize: 9.5,
    lineHeight: 12,
    fontWeight: '600',
    letterSpacing: 1.1,
    fontVariant: ['tabular-nums'],
  },
  posterMapWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 8,
  },
  reflectionOverlay: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 8,
    marginBottom: 10,
  },
  reflectionAccentBar: {
    width: 2,
    borderRadius: 1,
  },
  reflectionOverlayText: {
    flex: 1,
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: '500',
  },
  posterHeroRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 12,
    paddingBottom: 10,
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
    letterSpacing: 1.4,
  },
  posterHeroHeadline: {
    fontWeight: '900',
    letterSpacing: -0.8,
    fontVariant: ['tabular-nums'],
  },
  posterHeroDivider: {
    width: StyleSheet.hairlineWidth,
    height: 36,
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
    fontSize: 24,
    lineHeight: 26,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  posterActivitySub: {
    fontSize: 8,
    lineHeight: 11,
    fontWeight: '600',
    letterSpacing: 0.6,
  },
  posterKpiRow: {
    flexDirection: 'row',
    paddingTop: 10,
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
    letterSpacing: 0.8,
  },
  posterKpiValue: {
    fontSize: 12.5,
    lineHeight: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  posterFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 8,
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
    fontSize: 9.5,
    lineHeight: 12,
    fontWeight: '500',
    flexShrink: 1,
  },
  posterFooterCount: {
    fontSize: 9,
    lineHeight: 12,
    fontWeight: '600',
    letterSpacing: 0.6,
    fontVariant: ['tabular-nums'],
  },
  controlGroup: {
    gap: 8,
  },
  controlLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
    letterSpacing: 0.8,
  },
  swatchRow: {
    flexDirection: 'row',
    gap: 8,
  },
  swatchBtn: {
    flex: 1,
    padding: 6,
    alignItems: 'center',
    gap: 6,
  },
  swatchChip: {
    width: '100%',
    height: 24,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  swatchDot: {
    width: 8,
    height: 8,
    borderRadius: 2,
  },
  swatchLabel: {
    fontSize: 11,
    lineHeight: 14,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 36,
  },
  toggleLabelWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  toggleLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
  },
  reflectionInput: {
    minHeight: 60,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    lineHeight: 18,
    textAlignVertical: 'top',
  },
  reflectionInputWide: {
    minHeight: 96,
  },
  feedbackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  feedbackText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  actionsStack: {
    gap: 8,
    marginTop: 4,
  },
  actionsStackWide: {
    marginTop: 'auto',
  },
  primaryBtn: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primaryBtnText: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '700',
  },
  secondaryBtn: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  secondaryBtnText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '600',
  },
});
