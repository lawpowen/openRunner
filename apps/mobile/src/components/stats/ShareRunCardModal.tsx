import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import {
  alignTrackOvalTrajectory,
  escapeXml,
  formatDistance,
  formatDuration,
  formatPace,
  serializeActivityToGpx,
  type ActivityRecord,
  type PersonalRecord,
  type ShoeRecord,
  type TrackPoint,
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
import {
  capturePosterViewToPng,
  isNativePosterPngExportSupported,
  savePngUriToGallery,
  sharePngUri,
  type PosterCaptureViewNode,
} from '../../services/posterExport';

export type ShareCardTemplate = 'card' | 'route' | 'stats';
type InkPalette = 'white_orange' | 'pure_white' | 'obsidian';

export interface ShareRunCardModalProps {
  visible: boolean;
  activity: ActivityRecord | null;
  initialVariant?: ShareCardTemplate | 'dark_card' | 'transparent_sticker';
  onClose: () => void;
}

function normalizeTemplate(
  raw?: ShareRunCardModalProps['initialVariant'],
): ShareCardTemplate {
  if (raw === 'route' || raw === 'transparent_sticker') return 'route';
  if (raw === 'stats') return 'stats';
  return 'card';
}

interface MetricFlags {
  hr: boolean;
  gap: boolean;
  elev: boolean;
}

function buildStandaloneSvg(params: {
  activity: ActivityRecord;
  trackpoints?: readonly TrackPoint[];
  template: ShareCardTemplate;
  inkPalette: InkPalette;
  metrics: MetricFlags;
  unitSystem: UnitSystem;
  matchedPr?: PersonalRecord;
  shoe?: ShoeRecord;
}): string {
  const { activity, trackpoints, template, inkPalette, metrics, unitSystem, matchedPr, shoe } = params;
  const routeTrackpoints = trackpoints ?? activity.trackpoints;
  const distStr = formatDistance(activity.distanceMeters, unitSystem, 2);
  const paceStr = formatPace(activity.avgPaceSecPerKm, unitSystem);
  const durStr = formatDuration(activity.movingSec || activity.elapsedSec);
  const gapStr = activity.avgGapSecPerKm
    ? formatPace(activity.avgGapSecPerKm, unitSystem, false)
    : '--';
  const eleStr = `+${formatElevation(activity.elevationGainMeters, unitSystem)}`;
  const hrStr = activity.avgHr ? `${activity.avgHr} bpm` : '--';
  const titleStr = escapeXml(activity.title || 'openRunner');
  const dateStr = escapeXml(activity.startedAt.slice(0, 10));

  const inkStroke =
    inkPalette === 'white_orange'
      ? '#FF5A1F'
      : inkPalette === 'pure_white'
        ? '#FFFFFF'
        : '#090D16';
  const inkText = inkPalette === 'obsidian' ? '#090D16' : '#FFFFFF';
  const inkMuted =
    inkPalette === 'obsidian' ? 'rgba(9,13,22,0.72)' : 'rgba(255,255,255,0.78)';
  const inkGlow =
    inkPalette === 'white_orange'
      ? 'rgba(255,90,31,0.38)'
      : inkPalette === 'pure_white'
        ? 'rgba(255,255,255,0.26)'
        : 'rgba(9,13,22,0.16)';

  const extraInline: string[] = [];
  if (metrics.gap && activity.avgGapSecPerKm) extraInline.push(`GAP ${gapStr}`);
  if (metrics.hr && activity.avgHr) extraInline.push(hrStr);
  if (metrics.elev && activity.elevationGainMeters > 0) extraInline.push(eleStr);

  if (template === 'route') {
    const width = 640;
    const height = 560;
    const routeW = 540;
    const routeH = 290;
    const projected = projectTrackpointsToSvg(routeTrackpoints, routeW, routeH, 24);
    const metaLine = [paceStr, durStr, ...extraInline].join(' · ');

    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
      `  <g transform="translate(50, 36)">`,
      projected
        ? `    <polyline points="${projected.polylinePoints}" fill="none" stroke="${inkGlow}" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" />`
        : '',
      projected
        ? `    <polyline points="${projected.polylinePoints}" fill="none" stroke="${inkStroke}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />`
        : '',
      `  </g>`,
      `  <text x="320" y="400" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="60" font-weight="800" fill="${inkText}">${escapeXml(distStr)}</text>`,
      `  <text x="320" y="452" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="24" font-weight="700" fill="${inkText}">${escapeXml(metaLine)}</text>`,
      `  <text x="320" y="510" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="700" letter-spacing="3" fill="${inkMuted}">OPENRUNNER</text>`,
      `</svg>`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  if (template === 'stats') {
    const width = 640;
    const height = 420;
    const items: Array<{ label: string; value: string }> = [
      { label: 'DISTANCE', value: distStr },
      { label: 'PACE', value: paceStr },
      { label: 'TIME', value: durStr },
    ];
    if (metrics.gap && activity.avgGapSecPerKm) items.push({ label: 'GAP', value: gapStr });
    if (metrics.hr && activity.avgHr) items.push({ label: 'HR', value: `${activity.avgHr}` });
    if (metrics.elev && activity.elevationGainMeters > 0) items.push({ label: 'ELEV', value: eleStr });

    const rows = items.slice(0, 6);
    const cols = 3;
    const cellW = Math.floor((width - 80) / cols);
    const cellsXml = rows
      .map((item, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const cx = 40 + col * cellW + cellW / 2;
        const cy = row === 0 ? 140 : 270;
        return [
          `  <text x="${cx}" y="${cy - 34}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="600" letter-spacing="1.5" fill="${inkMuted}">${escapeXml(item.label)}</text>`,
          `  <text x="${cx}" y="${cy + 12}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="36" font-weight="800" fill="${inkText}">${escapeXml(item.value)}</text>`,
        ].join('\n');
      })
      .join('\n');

    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
      `  <text x="320" y="54" text-anchor="middle" font-family="system-ui, sans-serif" font-size="18" font-weight="700" fill="${inkMuted}">${dateStr} · ${titleStr}</text>`,
      cellsXml,
      `  <text x="320" y="368" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="700" letter-spacing="3" fill="${inkStroke}">OPENRUNNER</text>`,
      `</svg>`,
    ].join('\n');
  }

  // 'card' template
  const width = 640;
  const height = 800;
  const projected = projectTrackpointsToSvg(routeTrackpoints, 540, 300, 24);
  const secondaryCols: Array<{ label: string; value: string; color: string }> = [
    { label: 'TIME', value: durStr, color: '#F8FAFC' },
  ];
  if (metrics.gap) secondaryCols.push({ label: 'GAP', value: gapStr, color: '#34D399' });
  if (metrics.hr) secondaryCols.push({ label: 'HR', value: hrStr, color: '#F87171' });
  if (metrics.elev) secondaryCols.push({ label: 'ELEV', value: eleStr, color: '#7DD3FC' });

  const colW = Math.floor(552 / Math.max(1, secondaryCols.length));
  const secondaryXml = secondaryCols
    .map((c, i) => {
      const x = 44 + i * colW;
      return [
        `  <text x="${x}" y="626" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="#94A3B8">${c.label}</text>`,
        `  <text x="${x}" y="662" font-family="ui-monospace, Menlo, monospace" font-size="24" font-weight="700" fill="${c.color}">${escapeXml(c.value)}</text>`,
      ].join('\n');
    })
    .join('\n');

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
    `  <text x="44" y="68" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="600" fill="#94A3B8">${dateStr}</text>`,
    `  <text x="44" y="106" font-family="system-ui, -apple-system, sans-serif" font-size="28" font-weight="800" fill="#F8FAFC">${titleStr}</text>`,
    matchedPr
      ? `  <rect x="468" y="44" width="128" height="34" rx="10" fill="rgba(16,185,129,0.2)" /><text x="532" y="66" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="700" fill="#34D399">PR · ${escapeXml(matchedPr.distanceCategory)}</text>`
      : '',
    `  <rect x="40" y="132" width="560" height="316" rx="16" fill="#0B1220" />`,
    `  <g transform="translate(50, 140)">`,
    projected
      ? `    <polyline points="${projected.polylinePoints}" fill="none" stroke="rgba(255,90,31,0.34)" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" />`
      : '',
    projected
      ? `    <polyline points="${projected.polylinePoints}" fill="none" stroke="#FF5A1F" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" />`
      : '',
    `  </g>`,
    `  <text x="44" y="514" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="#94A3B8">DISTANCE</text>`,
    `  <text x="44" y="562" font-family="system-ui, sans-serif" font-size="44" font-weight="800" fill="#F8FAFC">${escapeXml(distStr)}</text>`,
    `  <text x="340" y="514" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="#94A3B8">AVG PACE</text>`,
    `  <text x="340" y="562" font-family="ui-monospace, Menlo, monospace" font-size="40" font-weight="800" fill="#FF7A47">${escapeXml(paceStr)}</text>`,
    secondaryXml,
    `  <line x1="44" y1="716" x2="596" y2="716" stroke="#23314A" stroke-width="1" />`,
    `  <text x="44" y="756" font-family="system-ui, sans-serif" font-size="18" font-weight="800" fill="#FF5A1F">openRunner</text>`,
    `  <text x="596" y="756" text-anchor="end" font-family="system-ui, sans-serif" font-size="14" font-weight="500" fill="#64748B">${escapeXml(shoe ? shoe.name : 'openRunner')}</text>`,
    `</svg>`,
  ]
    .filter(Boolean)
    .join('\n');
}

async function tryDownloadPngOnWeb(svgString: string, width: number, height: number, filename: string): Promise<boolean> {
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
    const scale = 2;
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

export function SubtleGridBackdrop({ width, height }: { width: number; height: number }): React.ReactElement {
  const cell = 14;
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const rects: React.ReactElement[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if ((r + c) % 2 === 0) {
        rects.push(
          <Rect
            key={`bg-${r}-${c}`}
            x={c * cell}
            y={r * cell}
            width={cell}
            height={cell}
            fill="rgba(148, 163, 184, 0.14)"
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
  initialVariant = 'card',
  onClose,
}: ShareRunCardModalProps): React.ReactElement | null {
  const { prs, shoes, unitSystem, locale, theme, t, loadActivityTrackpoints } = useApp();
  const { colors, surface, typography, skinId, mode } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const controlRadius = isZine || isChrono ? 6 : 10;
  const innerRadius = Math.max(4, controlRadius - 3);
  const chipRadius = isZine || isChrono ? 6 : 8;
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  const [template, setTemplate] = useState<ShareCardTemplate>(() => normalizeTemplate(initialVariant));
  const [inkPalette, setInkPalette] = useState<InkPalette>('white_orange');
  const [metrics, setMetrics] = useState<MetricFlags>({ hr: true, gap: true, elev: true });
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [statusIsError, setStatusIsError] = useState<boolean>(false);
  const [isExportingPng, setIsExportingPng] = useState<boolean>(false);
  const [isExportingGpx, setIsExportingGpx] = useState<boolean>(false);
  const cardCaptureRef = useRef<PosterCaptureViewNode>(null);
  const canNativePngExport = isNativePosterPngExportSupported();

  useEffect(() => {
    if (visible) {
      setTemplate(normalizeTemplate(initialVariant));
    }
  }, [visible, initialVariant]);

  const [hydratedTrackpoints, setHydratedTrackpoints] = useState<{
    activityId: string;
    updatedAt?: string;
    points: TrackPoint[];
  } | null>(null);

  const hasInlineTrackpoints = Boolean(activity?.trackpoints && activity.trackpoints.length > 0);
  const needsLazyHydration =
    visible &&
    Boolean(activity) &&
    !hasInlineTrackpoints &&
    (activity?.trackpointCount ?? 0) > 0;

  useEffect(() => {
    if (!needsLazyHydration || !activity) return;
    let cancelled = false;
    const targetId = activity.id;
    const targetUpdatedAt = activity.updatedAt;
    void loadActivityTrackpoints(targetId)
      .then((pts) => {
        if (!cancelled) {
          setHydratedTrackpoints({
            activityId: targetId,
            updatedAt: targetUpdatedAt,
            points: pts,
          });
        }
      })
      .catch(() => {
        // Keep modal usable with L0 routePreview if lazy trackpoint fetch fails
      });
    return () => {
      cancelled = true;
    };
  }, [needsLazyHydration, activity?.id, activity?.updatedAt, loadActivityTrackpoints]);

  const resolvedTrackpoints = useMemo<TrackPoint[]>(() => {
    if (!activity) return [];
    if (activity.trackpoints && activity.trackpoints.length > 0) {
      return activity.trackpoints;
    }
    if (
      hydratedTrackpoints &&
      hydratedTrackpoints.activityId === activity.id &&
      hydratedTrackpoints.updatedAt === activity.updatedAt
    ) {
      return hydratedTrackpoints.points;
    }
    return [];
  }, [activity, hydratedTrackpoints]);

  const displayTrackpoints = useMemo(() => {
    if (activity?.distanceAudit?.notes?.includes('track_oval_aligned')) {
      return resolvedTrackpoints;
    }
    return alignTrackOvalTrajectory(resolvedTrackpoints).trackpoints;
  }, [activity?.id, resolvedTrackpoints, activity?.distanceAudit?.notes]);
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

  const showNotice = (msg: string, isError = false) => {
    setStatusIsError(isError);
    setStatusFeedback(msg);
    setTimeout(() => setStatusFeedback(null), isError ? 3500 : 2800);
  };

  const handleSaveCard = async () => {
    if (isExportingPng) return;
    const pngName = `openrunner-${baseName}-${template}.png`;

    if (Platform.OS === 'web') {
      const dims =
        template === 'card'
          ? { w: 640, h: 800 }
          : template === 'route'
            ? { w: 640, h: 560 }
            : { w: 640, h: 420 };
      const svg = buildStandaloneSvg({
        activity,
        trackpoints: displayTrackpoints,
        template,
        inkPalette,
        metrics,
        unitSystem,
        matchedPr,
        shoe,
      });
      const ok = await tryDownloadPngOnWeb(svg, dims.w, dims.h, pngName);
      if (ok) {
        showNotice(isZh ? `已保存 ${pngName}` : `Saved ${pngName}`);
        return;
      }
      const res = await exportOrShareTextFile({
        filename: `openrunner-${baseName}-${template}.svg`,
        content: svg,
        mimeType: 'image/svg+xml',
        dialogTitle: isZh ? '分享卡片' : 'Share Card',
      });
      showNotice(
        res.method === 'download'
          ? isZh
            ? `已保存 ${res.filename}`
            : `Saved ${res.filename}`
          : t('common.copied'),
      );
      return;
    }

    if (canNativePngExport) {
      setIsExportingPng(true);
      try {
        const isTransparentSticker = template !== 'card';
        const captured = await capturePosterViewToPng(cardCaptureRef, {
          filename: pngName,
          targetWidth: 1080,
          backgroundColorHex: isTransparentSticker ? undefined : '#070B14',
        });
        if (captured) {
          const shared = await sharePngUri(
            captured.uri,
            isZh ? '分享高清卡片 PNG' : 'Share Card PNG',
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

    const svg = buildStandaloneSvg({
      activity,
      trackpoints: displayTrackpoints,
      template,
      inkPalette,
      metrics,
      unitSystem,
      matchedPr,
      shoe,
    });
    const res = await exportOrShareTextFile({
      filename: `openrunner-${baseName}-${template}.svg`,
      content: svg,
      mimeType: 'image/svg+xml',
      dialogTitle: isZh ? '分享卡片' : 'Share Card',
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
          : t('common.copied'),
    );
  };

  const handleSaveCardToGallery = async () => {
    if (isExportingPng || !canNativePngExport) return;
    const pngName = `openrunner-${baseName}-${template}.png`;
    setIsExportingPng(true);
    try {
      const isTransparentSticker = template !== 'card';
      const captured = await capturePosterViewToPng(cardCaptureRef, {
        filename: pngName,
        targetWidth: 1080,
        backgroundColorHex: isTransparentSticker ? undefined : '#070B14',
      });
      if (!captured) {
        showNotice(isZh ? '当前环境不支持保存相册' : 'Gallery save unavailable');
        return;
      }
      const res = await savePngUriToGallery(captured.uri, pngName);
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

  const handleExportGpx = async () => {
    if (isExportingGpx) return;
    setIsExportingGpx(true);
    try {
      const exportTrackpoints =
        resolvedTrackpoints.length > 0
          ? resolvedTrackpoints
          : (activity.trackpointCount ?? 0) > 0
            ? await loadActivityTrackpoints(activity.id)
            : resolvedTrackpoints;
      const gpx = serializeActivityToGpx(
        exportTrackpoints.length > 0 ? { ...activity, trackpoints: exportTrackpoints } : activity,
      );
      const res = await exportOrShareTextFile({
        filename: `openrunner-${baseName}.gpx`,
        content: gpx,
        mimeType: 'application/gpx+xml',
        dialogTitle: t('stats.exportGpx'),
      });
      showNotice(
        res.method === 'download'
          ? isZh
            ? `已下载 ${res.filename}`
            : `Downloaded ${res.filename}`
          : res.method === 'share'
            ? isZh
              ? '已打开分享面板'
              : 'Shared GPX'
            : t('common.copied'),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice(isZh ? `导出 GPX 失败：${msg}` : `GPX export failed: ${msg}`, true);
    } finally {
      setIsExportingGpx(false);
    }
  };

  const handleCopySummary = async () => {
    const lines = [
      `🏃 ${activity.title || 'openRunner Run'} (${activity.startedAt.slice(0, 10)})`,
      `${t('common.distance')}: ${formatDistance(activity.distanceMeters, unitSystem, 2)}`,
      `${t('common.pace')}: ${formatPace(activity.avgPaceSecPerKm, unitSystem)}${
        metrics.gap && activity.avgGapSecPerKm
          ? ` (GAP ${formatPace(activity.avgGapSecPerKm, unitSystem, false)})`
          : ''
      }`,
      `${t('common.duration')}: ${formatDuration(activity.movingSec || activity.elapsedSec)}`,
      metrics.hr && activity.avgHr
        ? `${t('common.heartRate')}: ${activity.avgHr} bpm${activity.maxHr ? ` (Max ${activity.maxHr})` : ''}`
        : null,
      metrics.elev
        ? `${t('common.elevation')}: +${formatElevation(activity.elevationGainMeters, unitSystem)}`
        : null,
      matchedPr ? `PR: ${matchedPr.distanceCategory}` : null,
      '— openRunner',
    ].filter(Boolean);
    await copyTextToClipboard(lines.join('\n'));
    showNotice(t('common.copied'));
  };

  const inkStroke =
    inkPalette === 'white_orange'
      ? '#FF5A1F'
      : inkPalette === 'pure_white'
        ? '#FFFFFF'
        : '#090D16';
  const inkGlow =
    inkPalette === 'white_orange'
      ? 'rgba(255,90,31,0.38)'
      : inkPalette === 'pure_white'
        ? 'rgba(255,255,255,0.28)'
        : 'rgba(9,13,22,0.16)';
  const inkText = inkPalette === 'obsidian' ? '#090D16' : '#FFFFFF';
  const inkSubText =
    inkPalette === 'obsidian' ? 'rgba(9,13,22,0.72)' : 'rgba(255,255,255,0.78)';

  const secondaryCardMetrics = [
    { key: 'time', label: isZh ? '用时' : 'TIME', value: formatDuration(activity.movingSec || activity.elapsedSec), color: '#F8FAFC' },
    metrics.gap
      ? {
          key: 'gap',
          label: 'GAP',
          value: activity.avgGapSecPerKm
            ? formatPace(activity.avgGapSecPerKm, unitSystem, false)
            : '--',
          color: '#34D399',
        }
      : null,
    metrics.hr
      ? {
          key: 'hr',
          label: isZh ? '心率' : 'HR',
          value: activity.avgHr ? `${activity.avgHr}` : '--',
          color: '#F87171',
        }
      : null,
    metrics.elev
      ? {
          key: 'elev',
          label: isZh ? '爬升' : 'ELEV',
          value: `+${formatElevation(activity.elevationGainMeters, unitSystem)}`,
          color: '#7DD3FC',
        }
      : null,
  ].filter(Boolean) as Array<{ key: string; label: string; value: string; color: string }>;

  const statsOverlayItems = [
    { label: isZh ? '距离' : 'DIST', value: formatDistance(activity.distanceMeters, unitSystem, 2) },
    { label: isZh ? '配速' : 'PACE', value: formatPace(activity.avgPaceSecPerKm, unitSystem, false) },
    { label: isZh ? '用时' : 'TIME', value: formatDuration(activity.movingSec || activity.elapsedSec) },
    metrics.gap && activity.avgGapSecPerKm
      ? { label: 'GAP', value: formatPace(activity.avgGapSecPerKm, unitSystem, false) }
      : null,
    metrics.hr && activity.avgHr
      ? { label: isZh ? '心率' : 'HR', value: `${activity.avgHr}` }
      : null,
    metrics.elev && activity.elevationGainMeters > 0
      ? { label: isZh ? '爬升' : 'ELEV', value: `+${formatElevation(activity.elevationGainMeters, unitSystem)}` }
      : null,
  ].filter(Boolean) as Array<{ label: string; value: string }>;

  const routeMetaParts = [
    formatPace(activity.avgPaceSecPerKm, unitSystem),
    formatDuration(activity.movingSec || activity.elapsedSec),
    metrics.hr && activity.avgHr ? `${activity.avgHr} bpm` : null,
    metrics.gap && activity.avgGapSecPerKm
      ? `GAP ${formatPace(activity.avgGapSecPerKm, unitSystem, false)}`
      : null,
  ].filter(Boolean);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <View style={[surface.cardStyle, styles.sheet, { backgroundColor: colors.surface }]}>
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: hairlineColor }]}>
            <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
              {isZh ? '分享' : 'Share'}
            </Text>
            <Pressable
              onPress={onClose}
              hitSlop={8}
              style={[
                styles.closeBtn,
                { backgroundColor: colors.surfaceMuted, borderRadius: controlRadius },
              ]}
            >
              <Ionicons name="close" size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
            {/* 3-Template Concentric Switcher: 卡片 | 路线 | 数据 */}
            <View
              style={[
                styles.segmentTrack,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: controlRadius,
                },
              ]}
            >
              {(
                [
                  { id: 'card' as const, label: isZh ? '卡片' : 'Card', icon: 'card-outline' as const },
                  { id: 'route' as const, label: isZh ? '路线' : 'Route', icon: 'map-outline' as const },
                  { id: 'stats' as const, label: isZh ? '数据' : 'Stats', icon: 'stats-chart-outline' as const },
                ]
              ).map((opt) => {
                const active = template === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => setTemplate(opt.id)}
                    style={[
                      styles.segmentBtn,
                      {
                        borderRadius: innerRadius,
                        backgroundColor: active ? colors.surface : 'transparent',
                        shadowOpacity: active ? (mode === 'dark' ? 0.24 : 0.08) : 0,
                      },
                    ]}
                  >
                    <Ionicons
                      name={opt.icon}
                      size={14}
                      color={active ? colors.textPrimary : colors.textMuted}
                    />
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

            {/* Preview Canvas */}
            {template === 'card' ? (
              <View ref={cardCaptureRef} collapsable={false} style={styles.darkCard}>
                <View style={styles.cardAccentStrip} />
                <View style={styles.cardTopMeta}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.cardDateText}>
                      {formatShortDate(activity.startedAt, locale)}
                    </Text>
                    <Text numberOfLines={1} style={styles.cardTitleText}>
                      {activity.title || 'openRunner'}
                    </Text>
                  </View>
                  {matchedPr && (
                    <View style={styles.prBadge}>
                      <Ionicons name="trophy" size={12} color="#34D399" />
                      <Text style={styles.prBadgeText}>
                        PR · {matchedPr.distanceCategory}
                      </Text>
                    </View>
                  )}
                </View>

                <View style={styles.darkRouteCanvas}>
                  <RouteSvg
                    trackpoints={displayTrackpoints}
                    routePreview={activity.routePreview}
                    width={290}
                    height={146}
                    padding={14}
                    strokeWidth={3.2}
                    strokeColor="#FF5A1F"
                    glowColor="rgba(255,90,31,0.34)"
                    showGrid
                  />
                </View>

                <View style={styles.heroStatsRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.metricLabelDark}>
                      {isZh ? '距离' : 'DISTANCE'}
                    </Text>
                    <Text style={styles.heroDistance}>
                      {formatDistance(activity.distanceMeters, unitSystem, 2)}
                    </Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.metricLabelDark}>
                      {isZh ? '平均配速' : 'AVG PACE'}
                    </Text>
                    <Text style={[styles.heroDistance, { color: '#FF7A47' }]}>
                      {formatPace(activity.avgPaceSecPerKm, unitSystem)}
                    </Text>
                  </View>
                </View>

                <View style={styles.subMetricsRow}>
                  {secondaryCardMetrics.map((m, idx) => (
                    <React.Fragment key={m.key}>
                      {idx > 0 ? <View style={styles.darkVerticalDivider} /> : null}
                      <View style={styles.subMetricCell}>
                        <Text style={styles.metricLabelDark}>{m.label}</Text>
                        <Text style={[styles.subMetricValue, { color: m.color }]}>
                          {m.value}
                        </Text>
                      </View>
                    </React.Fragment>
                  ))}
                </View>

                <View style={styles.cardFooter}>
                  <Text style={styles.cardBrand}>openRunner</Text>
                  <Text numberOfLines={1} style={styles.cardShoeText}>
                    {shoe ? shoe.name : formatShortDate(activity.startedAt, locale)}
                  </Text>
                </View>
              </View>
            ) : template === 'route' ? (
              <View style={styles.overlayPreviewFrame}>
                <SubtleGridBackdrop width={340} height={268} />
                <View ref={cardCaptureRef} collapsable={false} style={styles.overlayContent}>
                  <RouteSvg
                    trackpoints={displayTrackpoints}
                    routePreview={activity.routePreview}
                    width={256}
                    height={128}
                    padding={12}
                    strokeWidth={3.6}
                    strokeColor={inkStroke}
                    glowColor={inkGlow}
                    showMarkers={false}
                  />
                  <Text style={[styles.overlayHeroDist, { color: inkText }]}>
                    {formatDistance(activity.distanceMeters, unitSystem, 2)}
                  </Text>
                  <Text numberOfLines={1} style={[styles.overlaySub, { color: inkSubText }]}>
                    {routeMetaParts.join(' · ')}
                  </Text>
                  <Text style={[styles.overlayBrand, { color: inkSubText }]}>
                    OPENRUNNER
                  </Text>
                </View>
              </View>
            ) : (
              <View style={styles.overlayPreviewFrame}>
                <SubtleGridBackdrop width={340} height={236} />
                <View ref={cardCaptureRef} collapsable={false} style={styles.statsOverlayInner}>
                  <Text numberOfLines={1} style={[styles.statsOverlayDate, { color: inkSubText }]}>
                    {formatShortDate(activity.startedAt, locale)} · {activity.title || 'openRunner'}
                  </Text>
                  <View style={styles.statsOverlayGrid}>
                    {statsOverlayItems.map((item) => (
                      <View key={item.label} style={styles.statsOverlayCell}>
                        <Text style={[styles.statsOverlayLabel, { color: inkSubText }]}>
                          {item.label}
                        </Text>
                        <Text style={[styles.statsOverlayValue, { color: inkText }]}>
                          {item.value}
                        </Text>
                      </View>
                    ))}
                  </View>
                  <Text style={[styles.overlayBrand, { color: inkStroke }]}>
                    OPENRUNNER
                  </Text>
                </View>
              </View>
            )}

            {/* Ink Palette Switcher (route & stats only) */}
            {template !== 'card' ? (
              <View style={styles.optionRow}>
                {(
                  [
                    { id: 'white_orange' as const, label: isZh ? '白橙' : 'Orange' },
                    { id: 'pure_white' as const, label: isZh ? '纯白' : 'White' },
                    { id: 'obsidian' as const, label: isZh ? '深黑' : 'Dark' },
                  ]
                ).map((opt) => {
                  const active = inkPalette === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => setInkPalette(opt.id)}
                      style={[
                        styles.chipBtn,
                        {
                          borderRadius: chipRadius,
                          backgroundColor: active ? colors.accent : colors.surfaceMuted,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          {
                            color: active ? colors.accentText : colors.textSecondary,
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
            ) : null}

            {/* Metric Toggles */}
            <View style={styles.optionRow}>
              {(
                [
                  { key: 'hr' as const, label: isZh ? '心率' : 'HR' },
                  { key: 'gap' as const, label: 'GAP' },
                  { key: 'elev' as const, label: isZh ? '爬升' : 'Elev' },
                ]
              ).map((m) => {
                const active = metrics[m.key];
                return (
                  <Pressable
                    key={m.key}
                    onPress={() => setMetrics((prev) => ({ ...prev, [m.key]: !prev[m.key] }))}
                    style={[
                      styles.chipBtn,
                      {
                        borderRadius: chipRadius,
                        backgroundColor: active ? colors.accentSoft : colors.surfaceMuted,
                      },
                    ]}
                  >
                    <Ionicons
                      name={active ? 'checkmark' : 'add'}
                      size={13}
                      color={active ? (isZine ? colors.textPrimary : colors.accent) : colors.textMuted}
                    />
                    <Text
                      style={[
                        styles.chipText,
                        {
                          color: active ? (isZine ? colors.textPrimary : colors.accent) : colors.textMuted,
                          fontWeight: active ? '600' : '500',
                        },
                      ]}
                    >
                      {m.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* Status Toast */}
            {statusFeedback ? (
              <View
                style={[
                  styles.feedbackRow,
                  {
                    backgroundColor: statusIsError ? colors.dangerSoft : colors.emeraldSoft,
                    borderRadius: controlRadius,
                  },
                ]}
              >
                <Ionicons
                  name={statusIsError ? 'alert-circle' : 'checkmark-circle'}
                  size={16}
                  color={statusIsError ? colors.danger : colors.emerald}
                />
                <Text
                  style={[
                    typography.captionStrong,
                    { color: statusIsError ? colors.danger : colors.emerald },
                  ]}
                >
                  {statusFeedback}
                </Text>
              </View>
            ) : null}

            {/* Export & Share Actions */}
            <View style={styles.exportStack}>
              <Pressable
                disabled={isExportingPng}
                onPress={() => void handleSaveCard()}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: pressed ? colors.accentPressed : colors.accent,
                    borderRadius: controlRadius,
                    opacity: isExportingPng ? 0.68 : 1,
                  },
                ]}
              >
                <Ionicons name="share-outline" size={18} color={colors.accentText} />
                <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
                  {isExportingPng
                    ? isZh
                      ? '正在生成高清 PNG…'
                      : 'Rendering PNG…'
                    : canNativePngExport
                      ? template === 'card'
                        ? isZh
                          ? '分享高清卡片 PNG'
                          : 'Share Card PNG'
                        : isZh
                          ? '分享透明贴纸 PNG'
                          : 'Share Sticker PNG'
                      : isZh
                        ? '保存卡片'
                        : 'Save Card'}
                </Text>
              </Pressable>

              <View style={styles.secondaryRow}>
                {canNativePngExport ? (
                  <Pressable
                    disabled={isExportingPng}
                    onPress={() => void handleSaveCardToGallery()}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      {
                        backgroundColor: colors.surfaceMuted,
                        borderRadius: controlRadius,
                        opacity: isExportingPng ? 0.56 : pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <Ionicons name="download-outline" size={15} color={colors.textPrimary} />
                    <Text
                      numberOfLines={1}
                      style={[styles.secondaryBtnText, { color: colors.textPrimary }]}
                    >
                      {isZh ? '存相册' : 'Gallery'}
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable
                  disabled={isExportingGpx}
                  onPress={() => void handleExportGpx()}
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    {
                      backgroundColor: colors.surfaceMuted,
                      borderRadius: controlRadius,
                      opacity: isExportingGpx ? 0.56 : pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  <Ionicons name="map-outline" size={15} color={colors.textPrimary} />
                  <Text
                    numberOfLines={1}
                    style={[styles.secondaryBtnText, { color: colors.textPrimary }]}
                  >
                    {isExportingGpx
                      ? isZh
                        ? '导出中...'
                        : 'Exporting...'
                      : isZh
                        ? '导出 GPX'
                        : canNativePngExport
                          ? 'GPX'
                          : 'Export GPX'}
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
                  <Text
                    numberOfLines={1}
                    style={[styles.secondaryBtnText, { color: colors.textPrimary }]}
                  >
                    {isZh ? '复制摘要' : canNativePngExport ? 'Copy' : 'Copy Summary'}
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
  },
  sheet: {
    maxHeight: '92%',
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    overflow: 'hidden',
    padding: 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: {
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
  body: {
    padding: 16,
    gap: 12,
  },
  segmentTrack: {
    flexDirection: 'row',
    height: 38,
    padding: 3,
    gap: 2,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    shadowColor: '#000',
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  segmentText: {
    fontSize: 12,
    lineHeight: 16,
  },
  darkCard: {
    backgroundColor: '#070B14',
    borderRadius: 16,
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
  cardDateText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    color: '#94A3B8',
    fontVariant: ['tabular-nums'],
  },
  cardTitleText: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: '700',
    color: '#F8FAFC',
    marginTop: 2,
  },
  prBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: 'rgba(16, 185, 129, 0.2)',
  },
  prBadgeText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
    color: '#34D399',
  },
  darkRouteCanvas: {
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    backgroundColor: '#0B1220',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
  },
  heroStatsRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    marginTop: 14,
    gap: 12,
  },
  metricLabelDark: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
    color: '#94A3B8',
    letterSpacing: 0.5,
  },
  heroDistance: {
    fontSize: 28,
    lineHeight: 32,
    fontWeight: '800',
    color: '#F8FAFC',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  subMetricsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(148,163,184,0.2)',
  },
  darkVerticalDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
    backgroundColor: 'rgba(148,163,184,0.2)',
    marginHorizontal: 8,
  },
  subMetricCell: {
    flex: 1,
    gap: 2,
  },
  subMetricValue: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginHorizontal: 16,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(148,163,184,0.2)',
    gap: 10,
  },
  cardBrand: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: '800',
    color: '#FF5A1F',
  },
  cardShoeText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    color: '#64748B',
    flexShrink: 1,
  },
  overlayPreviewFrame: {
    minHeight: 240,
    borderRadius: 16,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlayContent: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  overlayHeroDist: {
    fontSize: 32,
    lineHeight: 36,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  overlaySub: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  overlayBrand: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 2.2,
    marginTop: 6,
  },
  statsOverlayInner: {
    width: '100%',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 16,
  },
  statsOverlayDate: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  statsOverlayGrid: {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 16,
  },
  statsOverlayCell: {
    width: '33.333%',
    alignItems: 'center',
    gap: 2,
  },
  statsOverlayLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
    letterSpacing: 0.6,
  },
  statsOverlayValue: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  optionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  chipBtn: {
    flex: 1,
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  chipText: {
    fontSize: 12,
    lineHeight: 16,
  },
  feedbackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  exportStack: {
    gap: 8,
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
  secondaryRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  secondaryBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
});
