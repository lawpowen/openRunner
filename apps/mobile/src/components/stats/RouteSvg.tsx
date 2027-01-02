import React, { useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, {
  Circle,
  Defs,
  Line,
  LinearGradient,
  Path,
  Polyline,
  Stop,
} from 'react-native-svg';
import type { RoutePreviewPoint, TrackPoint, UnitSystem } from '@openrunner/core';
import { formatDistance } from '@openrunner/core';
import { useTheme } from '../../store/AppContext';
import { formatElevation } from './statsHelpers';

export type RouteColorMode = 'solid' | 'pace' | 'elevation';

export interface ProjectedRoutePoint {
  x: number;
  y: number;
  pace?: number;
  elevationM?: number;
  hrBpm?: number;
  cumDistanceM: number;
}

export interface ProjectedRouteResult {
  points: ProjectedRoutePoint[];
  pathD: string;
  polylinePoints: string;
  minPace: number;
  maxPace: number;
  minEle: number;
  maxEle: number;
}

/**
 * Unwraps a sequence of longitudes so consecutive steps stay within (-180, 180],
 * preventing ~360 deg horizontal spikes when a route crosses the +/-180 antimeridian.
 */
function unwrapLongitudes(longitudes: readonly number[]): number[] {
  if (longitudes.length === 0) return [];
  const out = new Array<number>(longitudes.length);
  let prevRaw = longitudes[0]!;
  let prevUnwrapped = prevRaw;
  out[0] = prevUnwrapped;
  for (let i = 1; i < longitudes.length; i += 1) {
    const raw = longitudes[i]!;
    let delta = raw - prevRaw;
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    prevUnwrapped += delta;
    out[i] = prevUnwrapped;
    prevRaw = raw;
  }
  return out;
}

/**
 * Projects GPS lat/lon trackpoints into an SVG viewport while preserving true
 * geographic aspect ratio (cos(midLat) correction for longitude).
 */
export function projectTrackpointsToSvg(
  trackpoints: readonly TrackPoint[] | undefined,
  width: number,
  height: number,
  padding = 12,
  maxPoints = 900,
): ProjectedRouteResult | null {
  if (!trackpoints || trackpoints.length < 2) {
    return null;
  }

  const geoPoints = trackpoints.filter(
    (tp): tp is TrackPoint & { lat: number; lon: number } =>
      tp.lat !== undefined &&
      tp.lon !== undefined &&
      Number.isFinite(tp.lat) &&
      Number.isFinite(tp.lon),
  );

  if (geoPoints.length < 2) {
    return null;
  }

  // Downsample with exact evenly-spaced indices so sampled.length <= maxPoints strictly
  const safeMaxPoints = Math.max(2, maxPoints);
  const sampled: Array<TrackPoint & { lat: number; lon: number }> = [];
  if (geoPoints.length <= safeMaxPoints) {
    sampled.push(...geoPoints);
  } else {
    for (let k = 0; k < safeMaxPoints; k++) {
      const idx = Math.round((k * (geoPoints.length - 1)) / (safeMaxPoints - 1));
      const pt = geoPoints[idx];
      if (pt) sampled.push(pt);
    }
  }

  const unwrappedLons = unwrapLongitudes(sampled.map((pt) => pt.lon));

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minPace = Infinity;
  let maxPace = -Infinity;
  let minEle = Infinity;
  let maxEle = -Infinity;

  for (let i = 0; i < sampled.length; i += 1) {
    const pt = sampled[i]!;
    const lon = unwrappedLons[i]!;
    if (pt.lat < minLat) minLat = pt.lat;
    if (pt.lat > maxLat) maxLat = pt.lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (pt.smoothedPaceSecPerKm !== undefined && pt.smoothedPaceSecPerKm > 0) {
      if (pt.smoothedPaceSecPerKm < minPace) minPace = pt.smoothedPaceSecPerKm;
      if (pt.smoothedPaceSecPerKm > maxPace) maxPace = pt.smoothedPaceSecPerKm;
    }
    if (pt.elevationM !== undefined && Number.isFinite(pt.elevationM)) {
      if (pt.elevationM < minEle) minEle = pt.elevationM;
      if (pt.elevationM > maxEle) maxEle = pt.elevationM;
    }
  }

  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const lonCos = Math.max(0.2, Math.cos(midLatRad));

  const spanLon = Math.max(1e-6, (maxLon - minLon) * lonCos);
  const spanLat = Math.max(1e-6, maxLat - minLat);

  const innerW = Math.max(8, width - padding * 2);
  const innerH = Math.max(8, height - padding * 2);
  const scale = Math.min(innerW / spanLon, innerH / spanLat);

  const drawnW = spanLon * scale;
  const drawnH = spanLat * scale;
  const offsetX = padding + (innerW - drawnW) / 2;
  const offsetY = padding + (innerH - drawnH) / 2;

  const points: ProjectedRoutePoint[] = sampled.map((pt, i) => {
    const x = offsetX + (unwrappedLons[i]! - minLon) * lonCos * scale;
    const y = offsetY + (maxLat - pt.lat) * scale;
    return {
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      pace: pt.smoothedPaceSecPerKm,
      elevationM: pt.elevationM,
      hrBpm: pt.hrBpm,
      cumDistanceM: pt.cumDistanceM,
    };
  });

  const polylinePoints = points.map((p) => `${p.x},${p.y}`).join(' ');
  const pathD = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x} ${p.y}`)
    .join(' ');

  return {
    points,
    pathD,
    polylinePoints,
    minPace: Number.isFinite(minPace) ? minPace : 240,
    maxPace: Number.isFinite(maxPace) ? maxPace : 360,
    minEle: Number.isFinite(minEle) ? minEle : 0,
    maxEle: Number.isFinite(maxEle) ? maxEle : 50,
  };
}

interface SegmentPalette {
  fast: string;
  tempo: string;
  steady: string;
  easy: string;
}

function getPaceSegmentColor(
  paceSecPerKm: number,
  minPace: number,
  maxPace: number,
  palette: SegmentPalette,
): string {
  const span = Math.max(12, maxPace - minPace);
  // ratio 0 = fastest (accent), ratio 1 = slowest (emerald)
  const ratio = Math.max(0, Math.min(1, (paceSecPerKm - minPace) / span));
  if (ratio < 0.25) return palette.fast;
  if (ratio < 0.5) return palette.tempo;
  if (ratio < 0.75) return palette.steady;
  return palette.easy;
}

function getElevationSegmentColor(
  eleM: number,
  minEle: number,
  maxEle: number,
  palette: SegmentPalette,
): string {
  const span = Math.max(5, maxEle - minEle);
  // ratio 0 = low (emerald), ratio 1 = summit (accent)
  const ratio = Math.max(0, Math.min(1, (eleM - minEle) / span));
  if (ratio < 0.3) return palette.easy;
  if (ratio < 0.6) return palette.steady;
  if (ratio < 0.85) return palette.tempo;
  return palette.fast;
}

export interface RouteSvgProps {
  trackpoints?: readonly TrackPoint[];
  /** Compact L0 route preview (<= 64 lat/lon points) used when full trackpoints are not hydrated. */
  routePreview?: readonly RoutePreviewPoint[];
  width?: number;
  height?: number;
  padding?: number;
  strokeWidth?: number;
  colorMode?: RouteColorMode;
  strokeColor?: string;
  glowColor?: string;
  showMarkers?: boolean;
  showGrid?: boolean;
  maxPoints?: number;
}

function projectRoutePreviewToSvg(
  routePreview: readonly RoutePreviewPoint[] | undefined,
  width: number,
  height: number,
  padding = 12,
): ProjectedRouteResult | null {
  if (!routePreview || routePreview.length < 2) {
    return null;
  }
  const geoPoints = routePreview.filter(
    (pt): pt is RoutePreviewPoint =>
      Number.isFinite(pt.lat) && Number.isFinite(pt.lon),
  );
  if (geoPoints.length < 2) {
    return null;
  }

  const unwrappedLons = unwrapLongitudes(geoPoints.map((pt) => pt.lon));

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (let i = 0; i < geoPoints.length; i += 1) {
    const pt = geoPoints[i]!;
    const lon = unwrappedLons[i]!;
    if (pt.lat < minLat) minLat = pt.lat;
    if (pt.lat > maxLat) maxLat = pt.lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }

  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const lonCos = Math.max(0.2, Math.cos(midLatRad));
  const spanLon = Math.max(1e-6, (maxLon - minLon) * lonCos);
  const spanLat = Math.max(1e-6, maxLat - minLat);

  const innerW = Math.max(8, width - padding * 2);
  const innerH = Math.max(8, height - padding * 2);
  const scale = Math.min(innerW / spanLon, innerH / spanLat);

  const drawnW = spanLon * scale;
  const drawnH = spanLat * scale;
  const offsetX = padding + (innerW - drawnW) / 2;
  const offsetY = padding + (innerH - drawnH) / 2;

  const points: ProjectedRoutePoint[] = geoPoints.map((pt, i) => {
    const x = offsetX + (unwrappedLons[i]! - minLon) * lonCos * scale;
    const y = offsetY + (maxLat - pt.lat) * scale;
    return {
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      cumDistanceM: 0,
    };
  });

  const polylinePoints = points.map((p) => `${p.x},${p.y}`).join(' ');
  const pathD = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x} ${p.y}`)
    .join(' ');

  return {
    points,
    pathD,
    polylinePoints,
    minPace: 240,
    maxPace: 360,
    minEle: 0,
    maxEle: 50,
  };
}

export const RouteSvg = React.memo(function RouteSvg({
  trackpoints,
  routePreview,
  width = 72,
  height = 54,
  padding = 8,
  strokeWidth = 2.6,
  colorMode = 'solid',
  strokeColor,
  glowColor,
  showMarkers = true,
  showGrid = false,
  maxPoints,
}: RouteSvgProps): React.ReactElement {
  const { theme } = useTheme();
  const resolvedStroke = strokeColor ?? theme.colors.charts.routeStroke;
  const resolvedGlow = glowColor ?? theme.colors.charts.routeGlow;
  const segmentPalette = useMemo<SegmentPalette>(
    () => ({
      fast: theme.colors.accent,
      tempo: theme.colors.amber,
      steady: theme.colors.sky,
      easy: theme.colors.emerald,
    }),
    [theme.colors.accent, theme.colors.amber, theme.colors.sky, theme.colors.emerald],
  );

  const resolvedMaxPoints = maxPoints ?? (colorMode === 'solid' ? 900 : 360);
  const hasFullTrackpoints = Boolean(trackpoints && trackpoints.length >= 2);
  const projectedFromTrackpoints = useMemo(
    () =>
      hasFullTrackpoints
        ? projectTrackpointsToSvg(
            trackpoints,
            width,
            height,
            padding,
            resolvedMaxPoints,
          )
        : null,
    [hasFullTrackpoints, trackpoints, width, height, padding, resolvedMaxPoints],
  );
  const usingPreview = !projectedFromTrackpoints && Boolean(routePreview && routePreview.length >= 2);
  const projectedFromPreview = useMemo(
    () =>
      usingPreview
        ? projectRoutePreviewToSvg(routePreview, width, height, padding)
        : null,
    [usingPreview, routePreview, width, height, padding],
  );
  const projected = projectedFromTrackpoints ?? projectedFromPreview;
  const effectiveColorMode: RouteColorMode = projectedFromTrackpoints ? colorMode : 'solid';

  if (!projected) {
    return (
      <View
        style={[
          styles.emptyRoute,
          {
            width,
            height,
            backgroundColor: 'transparent',
          },
        ]}
      >
        <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
          <Line
            x1={padding}
            y1={height / 2}
            x2={width - padding}
            y2={height / 2}
            stroke={theme.colors.textMuted}
            strokeWidth={2}
            strokeDasharray="4 4"
            strokeLinecap="round"
          />
        </Svg>
      </View>
    );
  }

  const startPt = projected.points[0];
  const endPt = projected.points[projected.points.length - 1];
  const markerRadius = Math.max(2.6, Math.min(4.8, strokeWidth * 1.15));

  return (
    <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      {showGrid && (
        <>
          <Line
            x1={0}
            y1={height * 0.25}
            x2={width}
            y2={height * 0.25}
            stroke={theme.colors.charts.gridLine}
            strokeWidth={1}
          />
          <Line
            x1={0}
            y1={height * 0.5}
            x2={width}
            y2={height * 0.5}
            stroke={theme.colors.charts.gridLine}
            strokeWidth={1}
          />
          <Line
            x1={0}
            y1={height * 0.75}
            x2={width}
            y2={height * 0.75}
            stroke={theme.colors.charts.gridLine}
            strokeWidth={1}
          />
          <Line
            x1={width * 0.33}
            y1={0}
            x2={width * 0.33}
            y2={height}
            stroke={theme.colors.charts.gridLine}
            strokeWidth={1}
          />
          <Line
            x1={width * 0.66}
            y1={0}
            x2={width * 0.66}
            y2={height}
            stroke={theme.colors.charts.gridLine}
            strokeWidth={1}
          />
        </>
      )}

      {/* Outer soft glow */}
      <Polyline
        points={projected.polylinePoints}
        fill="none"
        stroke={resolvedGlow}
        strokeWidth={strokeWidth * 2.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {effectiveColorMode === 'solid' ? (
        <Polyline
          points={projected.polylinePoints}
          fill="none"
          stroke={resolvedStroke}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        projected.points.slice(1).map((pt, idx) => {
          const prev = projected.points[idx];
          if (!prev) return null;
          const segColor =
            effectiveColorMode === 'pace'
              ? getPaceSegmentColor(
                  pt.pace ?? prev.pace ?? projected.minPace,
                  projected.minPace,
                  projected.maxPace,
                  segmentPalette,
                )
              : getElevationSegmentColor(
                  pt.elevationM ?? prev.elevationM ?? projected.minEle,
                  projected.minEle,
                  projected.maxEle,
                  segmentPalette,
                );
          return (
            <Line
              key={`seg-${idx}`}
              x1={prev.x}
              y1={prev.y}
              x2={pt.x}
              y2={pt.y}
              stroke={segColor}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
            />
          );
        })
      )}

      {showMarkers && startPt && (
        <Circle
          cx={startPt.x}
          cy={startPt.y}
          r={markerRadius}
          fill={theme.colors.emerald}
          stroke={theme.colors.hudBg}
          strokeWidth={1.4}
        />
      )}
      {showMarkers && endPt && (
        <Circle
          cx={endPt.x}
          cy={endPt.y}
          r={markerRadius}
          fill={resolvedStroke}
          stroke="#FFFFFF"
          strokeWidth={1.4}
        />
      )}
    </Svg>
  );
});

export interface ElevationProfileSvgProps {
  trackpoints?: readonly TrackPoint[];
  width: number;
  height?: number;
  unitSystem: UnitSystem;
  showHrOverlay?: boolean;
}

export const ElevationProfileSvg = React.memo(function ElevationProfileSvg({
  trackpoints,
  width,
  height = 112,
  unitSystem,
  showHrOverlay = true,
}: ElevationProfileSvgProps): React.ReactElement | null {
  const { theme } = useTheme();

  const data = useMemo(() => {
    if (!trackpoints || trackpoints.length < 2) return null;
    const valid = trackpoints.filter(
      (tp) => tp.elevationM !== undefined && Number.isFinite(tp.elevationM),
    );
    if (valid.length < 2) return null;

    const totalDist = Math.max(1, valid[valid.length - 1]?.cumDistanceM ?? 1);
    let minEle = Infinity;
    let maxEle = -Infinity;
    let minHr = Infinity;
    let maxHr = -Infinity;
    let hrCount = 0;

    for (const tp of valid) {
      const ele = tp.elevationM ?? 0;
      if (ele < minEle) minEle = ele;
      if (ele > maxEle) maxEle = ele;
      if (tp.hrBpm !== undefined && tp.hrBpm > 0) {
        hrCount++;
        if (tp.hrBpm < minHr) minHr = tp.hrBpm;
        if (tp.hrBpm > maxHr) maxHr = tp.hrBpm;
      }
    }

    const elePad = Math.max(4, (maxEle - minEle) * 0.15);
    const yMin = Math.max(0, minEle - elePad);
    const yMax = maxEle + elePad;
    const ySpan = Math.max(10, yMax - yMin);

    const padL = 8;
    const padR = 8;
    const padT = 12;
    const padB = 14;
    const plotW = Math.max(40, width - padL - padR);
    const plotH = Math.max(30, height - padT - padB);

    const eleCoords = valid.map((tp) => {
      const x = padL + (tp.cumDistanceM / totalDist) * plotW;
      const y = padT + plotH - (((tp.elevationM ?? yMin) - yMin) / ySpan) * plotH;
      return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
    });

    const linePath = eleCoords
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x} ${p.y}`)
      .join(' ');
    const first = eleCoords[0];
    const last = eleCoords[eleCoords.length - 1];
    const bottomY = padT + plotH;
    const areaPath =
      first && last
        ? `${linePath} L${last.x} ${bottomY} L${first.x} ${bottomY} Z`
        : '';

    let hrPath = '';
    if (showHrOverlay && hrCount >= 2 && Number.isFinite(minHr) && Number.isFinite(maxHr)) {
      const hrSpan = Math.max(18, maxHr - minHr + 10);
      const hrPts = valid
        .filter((tp) => tp.hrBpm !== undefined && tp.hrBpm > 0)
        .map((tp) => {
          const x = padL + (tp.cumDistanceM / totalDist) * plotW;
          const y =
            padT +
            plotH * 0.85 -
            (((tp.hrBpm ?? minHr) - (minHr - 5)) / hrSpan) * (plotH * 0.72);
          return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
        });
      hrPath = hrPts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
    }

    return {
      linePath,
      areaPath,
      hrPath,
      minEle,
      maxEle,
      totalDist,
      hasHr: hrPath.length > 0,
      bottomY,
      padT,
    };
  }, [trackpoints, width, height, showHrOverlay]);

  if (!data) return null;

  return (
    <View>
      <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        <Defs>
          <LinearGradient id="eleFillGrad" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={theme.colors.charts.elevationStroke} stopOpacity="0.34" />
            <Stop offset="1" stopColor={theme.colors.charts.elevationStroke} stopOpacity="0.02" />
          </LinearGradient>
        </Defs>

        <Line
          x1={8}
          y1={data.padT}
          x2={width - 8}
          y2={data.padT}
          stroke={theme.colors.charts.gridLine}
          strokeWidth={1}
        />
        <Line
          x1={8}
          y1={(data.padT + data.bottomY) / 2}
          x2={width - 8}
          y2={(data.padT + data.bottomY) / 2}
          stroke={theme.colors.charts.gridLine}
          strokeWidth={1}
          strokeDasharray="3 3"
        />
        <Line
          x1={8}
          y1={data.bottomY}
          x2={width - 8}
          y2={data.bottomY}
          stroke={theme.colors.charts.gridLine}
          strokeWidth={1}
        />

        {data.areaPath.length > 0 && <Path d={data.areaPath} fill="url(#eleFillGrad)" />}
        {data.linePath.length > 0 && (
          <Path
            d={data.linePath}
            fill="none"
            stroke={theme.colors.charts.elevationStroke}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {data.hasHr && (
          <Path
            d={data.hrPath}
            fill="none"
            stroke={theme.colors.charts.hrLine}
            strokeWidth={1.8}
            strokeDasharray="4 2"
            strokeLinecap="round"
          />
        )}
      </Svg>
      <View style={styles.eleAxisRow}>
        <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
          0 {unitSystem === 'imperial' ? 'mi' : 'km'}
        </Text>
        <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
          {formatElevation(data.minEle, unitSystem)} – {formatElevation(data.maxEle, unitSystem)}
        </Text>
        <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
          {formatDistance(data.totalDist, unitSystem, 1)}
        </Text>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  emptyRoute: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  eleAxisRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 8,
    marginTop: 2,
  },
});
