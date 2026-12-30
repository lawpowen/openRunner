import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, {
  Circle,
  Line,
  Path,
  Polyline,
  Text as SvgText,
} from 'react-native-svg';
import type { ProjectedRoutePolyline, RecapRouteOverlayMode } from '@openrunner/core';

export type RecapPosterPaletteId =
  | 'olive_neon'
  | 'obsidian_volt'
  | 'alabaster_ink'
  | 'carbon_crimson';

export interface RecapPosterPalette {
  id: RecapPosterPaletteId;
  labelEn: string;
  labelZh: string;
  isLight: boolean;
  bg: string;
  bgElevated: string;
  accent: string;
  accentSoft: string;
  ink: string;
  muted: string;
  subtle: string;
  hairline: string;
  cardTint: string;
  routeOuter: string;
  routeMid: string;
  routeCore: string;
  gridColor: string;
  landFill: string;
  landStroke: string;
  graticule: string;
  pinBg: string;
  pinBorder: string;
  outerOpacityScale: number;
  midOpacityScale: number;
  coreOpacityScale: number;
}

export const RECAP_POSTER_PALETTES: Record<RecapPosterPaletteId, RecapPosterPalette> = {
  olive_neon: {
    id: 'olive_neon',
    labelEn: 'Olive Neon',
    labelZh: '橄榄霓虹',
    isLight: false,
    bg: '#1B2212',
    bgElevated: '#232C18',
    accent: '#C8FF2E',
    accentSoft: 'rgba(200, 255, 46, 0.14)',
    ink: '#F3F7EC',
    muted: 'rgba(243, 247, 236, 0.64)',
    subtle: 'rgba(243, 247, 236, 0.38)',
    hairline: 'rgba(243, 247, 236, 0.14)',
    cardTint: 'rgba(18, 24, 12, 0.72)',
    routeOuter: '#A8E81D',
    routeMid: '#C8FF2E',
    routeCore: '#ECFFC2',
    gridColor: 'rgba(243, 247, 236, 0.08)',
    landFill: '#27311B',
    landStroke: 'rgba(200, 255, 46, 0.22)',
    graticule: 'rgba(243, 247, 236, 0.06)',
    pinBg: 'rgba(21, 27, 14, 0.90)',
    pinBorder: 'rgba(200, 255, 46, 0.36)',
    outerOpacityScale: 1,
    midOpacityScale: 1,
    coreOpacityScale: 1,
  },
  obsidian_volt: {
    id: 'obsidian_volt',
    labelEn: 'Obsidian Volt',
    labelZh: '黑曜电柠',
    isLight: false,
    bg: '#0B0D12',
    bgElevated: '#131720',
    accent: '#D4FF00',
    accentSoft: 'rgba(212, 255, 0, 0.12)',
    ink: '#F5F7FA',
    muted: 'rgba(245, 247, 250, 0.62)',
    subtle: 'rgba(245, 247, 250, 0.36)',
    hairline: 'rgba(245, 247, 250, 0.13)',
    cardTint: 'rgba(11, 13, 18, 0.78)',
    routeOuter: '#A8CC00',
    routeMid: '#D4FF00',
    routeCore: '#F4FFBD',
    gridColor: 'rgba(245, 247, 250, 0.075)',
    landFill: '#171C27',
    landStroke: 'rgba(212, 255, 0, 0.20)',
    graticule: 'rgba(245, 247, 250, 0.055)',
    pinBg: 'rgba(12, 15, 22, 0.92)',
    pinBorder: 'rgba(212, 255, 0, 0.34)',
    outerOpacityScale: 1,
    midOpacityScale: 1,
    coreOpacityScale: 1,
  },
  alabaster_ink: {
    id: 'alabaster_ink',
    labelEn: 'Alabaster Ink',
    labelZh: '暖白墨迹',
    isLight: true,
    bg: '#F6F4EE',
    bgElevated: '#EAE6DC',
    accent: '#FF4D24',
    accentSoft: 'rgba(255, 77, 36, 0.11)',
    ink: '#141820',
    muted: 'rgba(20, 24, 32, 0.62)',
    subtle: 'rgba(20, 24, 32, 0.38)',
    hairline: 'rgba(20, 24, 32, 0.14)',
    cardTint: 'rgba(236, 232, 222, 0.86)',
    routeOuter: '#FF4D24',
    routeMid: '#E04422',
    routeCore: '#141820',
    gridColor: 'rgba(20, 24, 32, 0.08)',
    landFill: '#E3DED2',
    landStroke: 'rgba(20, 24, 32, 0.20)',
    graticule: 'rgba(20, 24, 32, 0.065)',
    pinBg: 'rgba(250, 248, 243, 0.94)',
    pinBorder: 'rgba(20, 24, 32, 0.22)',
    outerOpacityScale: 0.72,
    midOpacityScale: 0.68,
    coreOpacityScale: 0.82,
  },
  carbon_crimson: {
    id: 'carbon_crimson',
    labelEn: 'Sunset Coral',
    labelZh: '落日珊瑚',
    isLight: false,
    bg: '#161217',
    bgElevated: '#211A22',
    accent: '#FF6B4A',
    accentSoft: 'rgba(255, 107, 74, 0.15)',
    ink: '#F8F3F1',
    muted: 'rgba(248, 243, 241, 0.62)',
    subtle: 'rgba(248, 243, 241, 0.38)',
    hairline: 'rgba(248, 243, 241, 0.14)',
    cardTint: 'rgba(24, 18, 24, 0.78)',
    routeOuter: '#E04E30',
    routeMid: '#FF6B4A',
    routeCore: '#FFE0D4',
    gridColor: 'rgba(248, 243, 241, 0.075)',
    landFill: '#271F28',
    landStroke: 'rgba(255, 107, 74, 0.24)',
    graticule: 'rgba(248, 243, 241, 0.055)',
    pinBg: 'rgba(22, 17, 23, 0.92)',
    pinBorder: 'rgba(255, 107, 74, 0.36)',
    outerOpacityScale: 1,
    midOpacityScale: 1,
    coreOpacityScale: 1,
  },
};

export const RECAP_POSTER_PALETTE_LIST: readonly RecapPosterPalette[] = [
  RECAP_POSTER_PALETTES.olive_neon,
  RECAP_POSTER_PALETTES.obsidian_volt,
  RECAP_POSTER_PALETTES.alabaster_ink,
  RECAP_POSTER_PALETTES.carbon_crimson,
];

export interface RecapHeatmapSvgProps {
  routes: ReadonlyArray<ProjectedRoutePolyline>;
  paletteId: RecapPosterPaletteId;
  width: number;
  height: number;
  viewBoxWidth?: number;
  viewBoxHeight?: number;
  /** Used for the editorial geometric fallback when there are no GPS routes. */
  totalDistanceMeters?: number;
  activityCount?: number;
  isZh?: boolean;
  showFrameGuides?: boolean;
  overlayMode?: RecapRouteOverlayMode;
  compact?: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function polarToCartesian(cx: number, cy: number, radius: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: round1(cx + radius * Math.cos(rad)),
    y: round1(cy + radius * Math.sin(rad)),
  };
}

function describeArc(
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
): string {
  const clampedEnd = Math.min(endAngle, startAngle + 359.4);
  const start = polarToCartesian(cx, cy, radius, clampedEnd);
  const end = polarToCartesian(cx, cy, radius, startAngle);
  const largeArc = clampedEnd - startAngle <= 180 ? '0' : '1';
  return `M ${start.x} ${start.y} A ${round1(radius)} ${round1(radius)} 0 ${largeArc} 0 ${end.x} ${end.y}`;
}

interface FallbackRingSpec {
  rings: number[];
  arcs: Array<{
    radius: number;
    startAngle: number;
    endAngle: number;
    strokeWidth: number;
    isAccent: boolean;
    opacity: number;
  }>;
  ticks: Array<{ x1: number; y1: number; x2: number; y2: number; major: boolean }>;
  cx: number;
  cy: number;
  outerRadius: number;
}

function buildFallbackGeometry(
  viewW: number,
  viewH: number,
  totalDistanceMeters: number,
  activityCount: number,
): FallbackRingSpec {
  const cx = viewW / 2;
  const cy = viewH / 2;
  const outerRadius = Math.max(20, Math.min(viewW, viewH) * 0.36);
  const rings = [
    outerRadius,
    outerRadius * 0.78,
    outerRadius * 0.56,
    outerRadius * 0.34,
  ];

  const distKm = Math.max(0, totalDistanceMeters / 1000);
  const normalizedProgress = distKm > 0 ? clamp((distKm % 100) / 100 || 0.78, 0.16, 0.94) : 0.24;
  const secondarySweep = clamp(activityCount > 0 ? 48 + Math.min(activityCount, 24) * 9 : 96, 48, 285);

  const arcs = [
    {
      radius: outerRadius,
      startAngle: -18,
      endAngle: -18 + normalizedProgress * 310,
      strokeWidth: Math.max(1.8, outerRadius * 0.036),
      isAccent: true,
      opacity: 0.92,
    },
    {
      radius: outerRadius * 0.78,
      startAngle: 120,
      endAngle: 120 + secondarySweep,
      strokeWidth: Math.max(1.3, outerRadius * 0.022),
      isAccent: false,
      opacity: 0.55,
    },
    {
      radius: outerRadius * 0.56,
      startAngle: 225,
      endAngle: 225 + 145,
      strokeWidth: Math.max(1.1, outerRadius * 0.018),
      isAccent: true,
      opacity: 0.42,
    },
  ];

  const ticks: FallbackRingSpec['ticks'] = [];
  const tickCount = 24;
  for (let i = 0; i < tickCount; i++) {
    const angle = (i / tickCount) * 360;
    const major = i % 6 === 0;
    const innerR = outerRadius * (major ? 1.07 : 1.09);
    const outerR = outerRadius * (major ? 1.16 : 1.13);
    const p1 = polarToCartesian(cx, cy, innerR, angle);
    const p2 = polarToCartesian(cx, cy, outerR, angle);
    ticks.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, major });
  }

  return { rings, arcs, ticks, cx, cy, outerRadius };
}

function getNormalizedRoutes(routes: ReadonlyArray<ProjectedRoutePolyline>) {
  return routes
    .filter((r) => r.points.length >= 2)
    .slice()
    .sort((a, b) => a.weight - b.weight)
    .map((r) => ({
      activityId: r.activityId,
      weight: clamp(Number.isFinite(r.weight) ? r.weight : 0.6, 0.15, 1.4),
      polyline: r.points.map((p) => `${round1(p.x)},${round1(p.y)}`).join(' '),
    }));
}

/**
 * Generates pure SVG inner markup matching RecapHeatmapSvg visually so
 * standalone 2x PNG/SVG exports reproduce the exact layered heatmap glow.
 */
export function buildRecapHeatmapSvgInnerMarkup(params: {
  routes: ReadonlyArray<ProjectedRoutePolyline>;
  paletteId: RecapPosterPaletteId;
  viewBoxWidth: number;
  viewBoxHeight: number;
  totalDistanceMeters?: number;
  activityCount?: number;
  isZh?: boolean;
  showFrameGuides?: boolean;
  overlayMode?: RecapRouteOverlayMode;
  compact?: boolean;
  strokeScale?: number;
}): string {
  const {
    routes,
    paletteId,
    viewBoxWidth,
    viewBoxHeight,
    totalDistanceMeters = 0,
    activityCount = 0,
    isZh = false,
    showFrameGuides = true,
    overlayMode = 'geo_actual',
    compact = false,
    strokeScale = 1,
  } = params;

  const palette = RECAP_POSTER_PALETTES[paletteId];
  const lines: string[] = [];
  const cx = round1(viewBoxWidth / 2);
  const cy = round1(viewBoxHeight / 2);
  const minDim = Math.min(viewBoxWidth, viewBoxHeight);

  if (showFrameGuides && !compact) {
    const m = Math.round(minDim * 0.04);
    const len = Math.round(minDim * 0.045);
    const tick = round1(4 * strokeScale);
    const guideStroke = round1(1 * strokeScale);

    lines.push(
      `<path d="M ${m} ${m + len} L ${m} ${m} L ${m + len} ${m}" fill="none" stroke="${palette.gridColor}" stroke-width="${guideStroke}" />`,
      `<path d="M ${viewBoxWidth - m - len} ${m} L ${viewBoxWidth - m} ${m} L ${viewBoxWidth - m} ${m + len}" fill="none" stroke="${palette.gridColor}" stroke-width="${guideStroke}" />`,
      `<path d="M ${m} ${viewBoxHeight - m - len} L ${m} ${viewBoxHeight - m} L ${m + len} ${viewBoxHeight - m}" fill="none" stroke="${palette.gridColor}" stroke-width="${guideStroke}" />`,
      `<path d="M ${viewBoxWidth - m - len} ${viewBoxHeight - m} L ${viewBoxWidth - m} ${viewBoxHeight - m} L ${viewBoxWidth - m} ${viewBoxHeight - m - len}" fill="none" stroke="${palette.gridColor}" stroke-width="${guideStroke}" />`,
      `<line x1="${cx - tick}" y1="${cy}" x2="${cx + tick}" y2="${cy}" stroke="${palette.gridColor}" stroke-width="${guideStroke}" />`,
      `<line x1="${cx}" y1="${cy - tick}" x2="${cx}" y2="${cy + tick}" stroke="${palette.gridColor}" stroke-width="${guideStroke}" />`,
    );
  }

  const normalized = getNormalizedRoutes(routes);

  if (normalized.length > 0 && overlayMode === 'shape_stack') {
    const crestR = round1(minDim * (compact ? 0.44 : 0.41));
    const innerCrestR = round1(crestR * 0.68);
    lines.push(
      `<circle cx="${cx}" cy="${cy}" r="${crestR}" fill="none" stroke="${palette.gridColor}" stroke-width="${round1(1 * strokeScale)}" stroke-dasharray="${round1(3 * strokeScale)} ${round1(4 * strokeScale)}" />`,
      `<circle cx="${cx}" cy="${cy}" r="${innerCrestR}" fill="none" stroke="${palette.gridColor}" stroke-width="${round1(0.8 * strokeScale)}" />`,
    );
  }

  if (normalized.length === 0) {
    const geo = buildFallbackGeometry(
      viewBoxWidth,
      viewBoxHeight,
      totalDistanceMeters,
      activityCount,
    );
    for (const r of geo.rings) {
      lines.push(
        `<circle cx="${round1(geo.cx)}" cy="${round1(geo.cy)}" r="${round1(r)}" fill="none" stroke="${palette.hairline}" stroke-width="${round1((compact ? 0.8 : 1) * strokeScale)}" />`,
      );
    }
    if (!compact) {
      for (const t of geo.ticks) {
        lines.push(
          `<line x1="${t.x1}" y1="${t.y1}" x2="${t.x2}" y2="${t.y2}" stroke="${t.major ? palette.muted : palette.gridColor}" stroke-width="${round1((t.major ? 1.4 : 0.9) * strokeScale)}" stroke-linecap="round" />`,
        );
      }
    }
    for (const arc of geo.arcs) {
      lines.push(
        `<path d="${describeArc(geo.cx, geo.cy, arc.radius, arc.startAngle, arc.endAngle)}" fill="none" stroke="${arc.isAccent ? palette.accent : palette.ink}" stroke-opacity="${arc.opacity}" stroke-width="${round1(arc.strokeWidth * strokeScale)}" stroke-linecap="round" />`,
      );
    }
    if (!compact) {
      const label = isZh ? '室内 · 无轨迹' : 'INDOOR · LOG';
      lines.push(
        `<text x="${round1(geo.cx)}" y="${round1(geo.cy + 4 * strokeScale)}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="${round1(9.5 * strokeScale)}" font-weight="600" letter-spacing="${round1(1.6 * strokeScale)}" fill="${palette.muted}">${label}</text>`,
      );
    }
    return lines.join('\n');
  }

  // Multi-route density attenuation so 150+ routes naturally bloom brightest on overlap
  const densityFactor = clamp(Math.sqrt(18 / Math.max(10, normalized.length)), 0.56, 1.08);
  const compactScale = compact ? 0.72 : 1;
  const outerBase = 5.4 * strokeScale * compactScale;
  const midBase = 2.3 * strokeScale * compactScale;
  const coreBase = 1.05 * strokeScale * compactScale;

  // Pass 1: Soft outer wash glow
  for (const r of normalized) {
    const op =
      round1(
        clamp((0.055 + r.weight * 0.045) * densityFactor * palette.outerOpacityScale, 0.03, 0.14) *
          100,
      ) / 100;
    const sw = round1(outerBase * (0.85 + r.weight * 0.35));
    lines.push(
      `<polyline points="${r.polyline}" fill="none" stroke="${palette.routeOuter}" stroke-opacity="${op}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />`,
    );
  }

  // Pass 2: Mid luminous corridor stroke
  for (const r of normalized) {
    const op =
      round1(
        clamp((0.15 + r.weight * 0.13) * densityFactor * palette.midOpacityScale, 0.09, 0.34) *
          100,
      ) / 100;
    const sw = round1(midBase * (0.82 + r.weight * 0.28));
    lines.push(
      `<polyline points="${r.polyline}" fill="none" stroke="${palette.routeMid}" stroke-opacity="${op}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />`,
    );
  }

  // Pass 3: Crisp core filament
  for (const r of normalized) {
    const op =
      round1(
        clamp((0.30 + r.weight * 0.26) * densityFactor * palette.coreOpacityScale, 0.22, 0.78) *
          100,
      ) / 100;
    const sw = round1(coreBase * (0.85 + r.weight * 0.22));
    lines.push(
      `<polyline points="${r.polyline}" fill="none" stroke="${palette.routeCore}" stroke-opacity="${op}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />`,
    );
  }

  return lines.join('\n');
}

export function RecapHeatmapSvg({
  routes,
  paletteId,
  width,
  height,
  viewBoxWidth,
  viewBoxHeight,
  totalDistanceMeters = 0,
  activityCount = 0,
  isZh = false,
  showFrameGuides = true,
  overlayMode = 'geo_actual',
  compact = false,
}: RecapHeatmapSvgProps): React.ReactElement {
  const palette = RECAP_POSTER_PALETTES[paletteId];
  const vbW = viewBoxWidth ?? width;
  const vbH = viewBoxHeight ?? height;

  const normalizedRoutes = useMemo(() => getNormalizedRoutes(routes), [routes]);
  const densityFactor = useMemo(
    () => clamp(Math.sqrt(18 / Math.max(10, normalizedRoutes.length)), 0.56, 1.08),
    [normalizedRoutes.length],
  );

  const fallback = useMemo(
    () =>
      normalizedRoutes.length === 0
        ? buildFallbackGeometry(vbW, vbH, totalDistanceMeters, activityCount)
        : null,
    [normalizedRoutes.length, vbW, vbH, totalDistanceMeters, activityCount],
  );

  const minDim = Math.min(vbW, vbH);
  const guideMargin = Math.round(minDim * 0.04);
  const guideLen = Math.round(minDim * 0.045);
  const cx = vbW / 2;
  const cy = vbH / 2;
  const compactScale = compact ? 0.72 : 1;
  const crestR = minDim * (compact ? 0.44 : 0.41);

  return (
    <View style={[styles.container, { width, height }]}>
      <Svg width={width} height={height} viewBox={`0 0 ${vbW} ${vbH}`}>
        {showFrameGuides && !compact ? (
          <>
            <Path
              d={`M ${guideMargin} ${guideMargin + guideLen} L ${guideMargin} ${guideMargin} L ${guideMargin + guideLen} ${guideMargin}`}
              fill="none"
              stroke={palette.gridColor}
              strokeWidth={1}
            />
            <Path
              d={`M ${vbW - guideMargin - guideLen} ${guideMargin} L ${vbW - guideMargin} ${guideMargin} L ${vbW - guideMargin} ${guideMargin + guideLen}`}
              fill="none"
              stroke={palette.gridColor}
              strokeWidth={1}
            />
            <Path
              d={`M ${guideMargin} ${vbH - guideMargin - guideLen} L ${guideMargin} ${vbH - guideMargin} L ${guideMargin + guideLen} ${vbH - guideMargin}`}
              fill="none"
              stroke={palette.gridColor}
              strokeWidth={1}
            />
            <Path
              d={`M ${vbW - guideMargin - guideLen} ${vbH - guideMargin} L ${vbW - guideMargin} ${vbH - guideMargin} L ${vbW - guideMargin} ${vbH - guideMargin - guideLen}`}
              fill="none"
              stroke={palette.gridColor}
              strokeWidth={1}
            />
            <Line
              x1={cx - 4}
              y1={cy}
              x2={cx + 4}
              y2={cy}
              stroke={palette.gridColor}
              strokeWidth={1}
            />
            <Line
              x1={cx}
              y1={cy - 4}
              x2={cx}
              y2={cy + 4}
              stroke={palette.gridColor}
              strokeWidth={1}
            />
          </>
        ) : null}

        {normalizedRoutes.length > 0 && overlayMode === 'shape_stack' ? (
          <>
            <Circle
              cx={cx}
              cy={cy}
              r={crestR}
              fill="none"
              stroke={palette.gridColor}
              strokeWidth={1}
              strokeDasharray="3 4"
            />
            <Circle
              cx={cx}
              cy={cy}
              r={crestR * 0.68}
              fill="none"
              stroke={palette.gridColor}
              strokeWidth={0.8}
            />
          </>
        ) : null}

        {fallback ? (
          <>
            {fallback.rings.map((r, idx) => (
              <Circle
                key={`ring-${idx}`}
                cx={fallback.cx}
                cy={fallback.cy}
                r={r}
                fill="none"
                stroke={palette.hairline}
                strokeWidth={compact ? 0.8 : 1}
              />
            ))}
            {!compact
              ? fallback.ticks.map((t, idx) => (
                  <Line
                    key={`tick-${idx}`}
                    x1={t.x1}
                    y1={t.y1}
                    x2={t.x2}
                    y2={t.y2}
                    stroke={t.major ? palette.muted : palette.gridColor}
                    strokeWidth={t.major ? 1.4 : 0.9}
                    strokeLinecap="round"
                  />
                ))
              : null}
            {fallback.arcs.map((arc, idx) => (
              <Path
                key={`arc-${idx}`}
                d={describeArc(fallback.cx, fallback.cy, arc.radius, arc.startAngle, arc.endAngle)}
                fill="none"
                stroke={arc.isAccent ? palette.accent : palette.ink}
                strokeOpacity={arc.opacity}
                strokeWidth={arc.strokeWidth}
                strokeLinecap="round"
              />
            ))}
            {!compact ? (
              <SvgText
                x={fallback.cx}
                y={fallback.cy + 4}
                textAnchor="middle"
                fontSize={9.5}
                fontWeight="600"
                letterSpacing={1.5}
                fill={palette.muted}
              >
                {isZh ? '室内 · 无轨迹' : 'INDOOR · LOG'}
              </SvgText>
            ) : null}
          </>
        ) : (
          <>
            {/* Layer 1: Wide low-opacity outer glow */}
            {normalizedRoutes.map((r) => (
              <Polyline
                key={`outer-${r.activityId}`}
                points={r.polyline}
                fill="none"
                stroke={palette.routeOuter}
                strokeOpacity={clamp(
                  (0.055 + r.weight * 0.045) * densityFactor * palette.outerOpacityScale,
                  0.03,
                  0.14,
                )}
                strokeWidth={5.4 * compactScale * (0.85 + r.weight * 0.35)}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}

            {/* Layer 2: Mid luminous corridor */}
            {normalizedRoutes.map((r) => (
              <Polyline
                key={`mid-${r.activityId}`}
                points={r.polyline}
                fill="none"
                stroke={palette.routeMid}
                strokeOpacity={clamp(
                  (0.15 + r.weight * 0.13) * densityFactor * palette.midOpacityScale,
                  0.09,
                  0.34,
                )}
                strokeWidth={2.3 * compactScale * (0.82 + r.weight * 0.28)}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}

            {/* Layer 3: Crisp translucent core filament */}
            {normalizedRoutes.map((r) => (
              <Polyline
                key={`core-${r.activityId}`}
                points={r.polyline}
                fill="none"
                stroke={palette.routeCore}
                strokeOpacity={clamp(
                  (0.30 + r.weight * 0.26) * densityFactor * palette.coreOpacityScale,
                  0.22,
                  0.78,
                )}
                strokeWidth={1.05 * compactScale * (0.85 + r.weight * 0.22)}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
          </>
        )}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
