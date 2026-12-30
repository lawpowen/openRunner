import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, {
  Circle,
  ClipPath,
  Defs,
  G,
  Line,
  Path,
  Polygon,
  Rect,
  Text as SvgText,
} from 'react-native-svg';
import {
  WORLD_LANDMASS_OUTLINES,
  escapeXml,
  formatDistance,
  type RecapLocationCluster,
  type UnitSystem,
} from '@openrunner/core';
import { RECAP_POSTER_PALETTES, type RecapPosterPaletteId } from './RecapHeatmapSvg';

export interface RecapWorldMapSvgProps {
  locations: ReadonlyArray<RecapLocationCluster>;
  paletteId: RecapPosterPaletteId;
  width: number;
  height: number;
  viewBoxWidth?: number;
  viewBoxHeight?: number;
  unitSystem?: UnitSystem;
  isZh?: boolean;
  compact?: boolean;
  showFrameGuides?: boolean;
}

interface MapViewport {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  cosRef: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  isGlobal: boolean;
}

interface ProjectedPin {
  location: RecapLocationCluster;
  x: number;
  y: number;
  rank: number;
}

interface PlacedLabel {
  id: string;
  pinX: number;
  pinY: number;
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  anchorX: number;
  anchorY: number;
  title: string;
  meta: string;
  fontSizeTitle: number;
  fontSizeMeta: number;
}

interface WorldMapScene {
  landPolygons: string[];
  graticuleLines: Array<{ x1: number; y1: number; x2: number; y2: number; isEquator: boolean }>;
  arcs: Array<{ d: string }>;
  pins: ProjectedPin[];
  labels: PlacedLabel[];
  isEmpty: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // CJK ideographs & fullwidth chars
    if (code >= 0x2e80 && code <= 0x9fff) {
      width += fontSize * 1.02;
    } else if (text[i] === ' ' || text[i] === '·') {
      width += fontSize * 0.42;
    } else {
      width += fontSize * 0.62;
    }
  }
  return width;
}

function computeMapViewport(
  locations: ReadonlyArray<RecapLocationCluster>,
  vbW: number,
  vbH: number,
  compact: boolean,
): MapViewport {
  const globalMinLon = -168;
  const globalMaxLon = 178;
  const globalMinLat = -54;
  const globalMaxLat = 74;

  let minLon = globalMinLon;
  let maxLon = globalMaxLon;
  let minLat = globalMinLat;
  let maxLat = globalMaxLat;
  let isGlobal = true;

  if (locations.length === 1) {
    const loc = locations[0]!;
    const halfLon = compact ? 18 : 16;
    const halfLat = compact ? 13 : 12;
    minLon = clamp(loc.lon - halfLon, -176, 176 - halfLon * 2);
    maxLon = minLon + halfLon * 2;
    minLat = clamp(loc.lat - halfLat, -60, 74 - halfLat * 2);
    maxLat = minLat + halfLat * 2;
    isGlobal = false;
  } else if (locations.length >= 2) {
    let rawMinLon = Infinity;
    let rawMaxLon = -Infinity;
    let rawMinLat = Infinity;
    let rawMaxLat = -Infinity;
    for (const loc of locations) {
      if (loc.lon < rawMinLon) rawMinLon = loc.lon;
      if (loc.lon > rawMaxLon) rawMaxLon = loc.lon;
      if (loc.lat < rawMinLat) rawMinLat = loc.lat;
      if (loc.lat > rawMaxLat) rawMaxLat = loc.lat;
    }

    const rawLonSpan = rawMaxLon - rawMinLon;
    const rawLatSpan = rawMaxLat - rawMinLat;

    if (rawLonSpan <= 130 && rawLatSpan <= 72) {
      // Regional or continental framing with generous label margin
      const padLon = Math.max(compact ? 10 : 14, rawLonSpan * (compact ? 0.28 : 0.36));
      const padLat = Math.max(compact ? 8 : 11, rawLatSpan * (compact ? 0.3 : 0.38));
      const targetLonSpan = Math.max(28, rawLonSpan + padLon * 2);
      const targetLatSpan = Math.max(22, rawLatSpan + padLat * 2);
      const centerLon = (rawMinLon + rawMaxLon) / 2;
      const centerLat = (rawMinLat + rawMaxLat) / 2;

      minLon = clamp(centerLon - targetLonSpan / 2, -176, 176);
      maxLon = clamp(centerLon + targetLonSpan / 2, -176, 176);
      minLat = clamp(centerLat - targetLatSpan / 2, -58, 76);
      maxLat = clamp(centerLat + targetLatSpan / 2, -58, 76);
      isGlobal = maxLon - minLon > 170;
    }
  }

  const centerLat = (minLat + maxLat) / 2;
  const cosRef = isGlobal
    ? 0.86
    : clamp(Math.cos(centerLat * (Math.PI / 180)), 0.42, 1);

  const innerPadX = compact ? vbW * 0.05 : vbW * 0.06;
  const innerPadY = compact ? vbH * 0.06 : vbH * 0.08;
  const innerW = Math.max(10, vbW - innerPadX * 2);
  const innerH = Math.max(10, vbH - innerPadY * 2);

  const spanX = Math.max(1, (maxLon - minLon) * cosRef);
  const spanY = Math.max(1, maxLat - minLat);
  const scale = Math.min(innerW / spanX, innerH / spanY);
  const drawW = spanX * scale;
  const drawH = spanY * scale;

  return {
    minLon,
    maxLon,
    minLat,
    maxLat,
    cosRef,
    scale,
    offsetX: innerPadX + (innerW - drawW) / 2,
    offsetY: innerPadY + (innerH - drawH) / 2,
    isGlobal,
  };
}

function projectLonLat(lon: number, lat: number, vp: MapViewport): { x: number; y: number } {
  return {
    x: round1(vp.offsetX + (lon - vp.minLon) * vp.cosRef * vp.scale),
    y: round1(vp.offsetY + (vp.maxLat - lat) * vp.scale),
  };
}

function shortenCountryEn(countryEn: string, countryCode: string): string {
  if (countryEn.length <= 10) return countryEn;
  if (countryCode === 'US') return 'USA';
  if (countryCode === 'GB') return 'UK';
  if (countryCode === 'KR') return 'S. Korea';
  if (countryCode === 'NZ') return 'NZ';
  if (countryCode === 'AE') return 'UAE';
  return countryCode || countryEn.slice(0, 8);
}

function formatPinTitle(loc: RecapLocationCluster, isZh: boolean): string {
  if (isZh) {
    if (loc.cityZh === loc.countryZh || loc.countryZh.startsWith('中国') && loc.countryCode !== 'CN') {
      return loc.cityZh;
    }
    return `${loc.cityZh} · ${loc.countryZh}`;
  }
  if (loc.cityEn === loc.countryEn) {
    return loc.cityEn;
  }
  return `${loc.cityEn} · ${shortenCountryEn(loc.countryEn, loc.countryCode)}`;
}

function formatPinMeta(
  loc: RecapLocationCluster,
  unitSystem: UnitSystem,
  isZh: boolean,
): string {
  const dist = formatDistance(loc.totalDistanceMeters, unitSystem, 0);
  const runs = isZh ? `${loc.runCount}次` : `${loc.runCount}r`;
  return `${dist} · ${runs}`;
}

function boxesOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  gutter: number,
): boolean {
  return !(
    ax + aw + gutter <= bx ||
    bx + bw + gutter <= ax ||
    ay + ah + gutter <= by ||
    by + bh + gutter <= ay
  );
}

function computeLeaderAnchor(
  pinX: number,
  pinY: number,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
): { anchorX: number; anchorY: number } {
  const cx = clamp(pinX, boxX + 4, boxX + boxW - 4);
  const cy = clamp(pinY, boxY + 4, boxY + boxH - 4);
  return { anchorX: round1(cx), anchorY: round1(cy) };
}

function computeWorldMapScene(params: {
  locations: ReadonlyArray<RecapLocationCluster>;
  vbW: number;
  vbH: number;
  unitSystem: UnitSystem;
  isZh: boolean;
  compact: boolean;
  strokeScale: number;
}): WorldMapScene {
  const { locations, vbW, vbH, unitSystem, isZh, compact, strokeScale } = params;
  const vp = computeMapViewport(locations, vbW, vbH, compact);

  // 1. Graticule lines across full viewport
  const stepDeg = vp.isGlobal ? 30 : vp.maxLon - vp.minLon > 60 ? 20 : 10;
  const graticuleLines: WorldMapScene['graticuleLines'] = [];
  for (let lon = -180; lon <= 180; lon += stepDeg) {
    const pTop = projectLonLat(lon, 82, vp);
    if (pTop.x >= -2 && pTop.x <= vbW + 2) {
      graticuleLines.push({ x1: pTop.x, y1: 0, x2: pTop.x, y2: vbH, isEquator: false });
    }
  }
  for (let lat = -60; lat <= 80; lat += stepDeg) {
    const pLeft = projectLonLat(-180, lat, vp);
    if (pLeft.y >= -2 && pLeft.y <= vbH + 2) {
      graticuleLines.push({
        x1: 0,
        y1: pLeft.y,
        x2: vbW,
        y2: pLeft.y,
        isEquator: lat === 0,
      });
    }
  }

  // 2. Projected landmass polygons (skip polygons completely offscreen)
  const landPolygons: string[] = [];
  for (const loop of WORLD_LANDMASS_OUTLINES) {
    let anyVisible = false;
    const pts: string[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [lon, lat] of loop) {
      const p = projectLonLat(lon, lat, vp);
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      pts.push(`${p.x},${p.y}`);
    }
    if (maxX >= -10 && minX <= vbW + 10 && maxY >= -10 && minY <= vbH + 10) {
      anyVisible = true;
    }
    if (anyVisible && pts.length >= 3) {
      landPolygons.push(pts.join(' '));
    }
  }

  // 3. Project pins
  const pins: ProjectedPin[] = locations.map((loc, idx) => {
    const p = projectLonLat(loc.lon, loc.lat, vp);
    return {
      location: loc,
      x: p.x,
      y: p.y,
      rank: idx,
    };
  });

  // 4. Curved journey arcs connecting top pins (ordered west-to-east for clean sweeping flow)
  const arcs: WorldMapScene['arcs'] = [];
  if (pins.length >= 2) {
    const ordered = pins
      .slice(0, 8)
      .slice()
      .sort((a, b) => a.x - b.x || a.y - b.y);
    for (let i = 0; i < ordered.length - 1; i++) {
      const a = ordered[i]!;
      const b = ordered[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 4) continue;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const lift = clamp(dist * 0.22, 8 * strokeScale, 42 * strokeScale);
      const ctrlX = round1(midX - (dy / dist) * (lift * 0.35));
      const ctrlY = round1(midY - lift);
      arcs.push({ d: `M ${a.x} ${a.y} Q ${ctrlX} ${ctrlY} ${b.x} ${b.y}` });
    }
  }

  // 5. Non-overlapping callout labels (omitted in compact mini-map mode)
  const labels: PlacedLabel[] = [];
  if (!compact && pins.length > 0) {
    const maxLabeledPins = Math.min(pins.length, 6);
    const labeledPins = pins.slice(0, maxLabeledPins);
    const centroidX =
      labeledPins.reduce((acc, p) => acc + p.x, 0) / Math.max(1, labeledPins.length);
    const centroidY =
      labeledPins.reduce((acc, p) => acc + p.y, 0) / Math.max(1, labeledPins.length);

    const fontSizeTitle = round1((labeledPins.length >= 5 ? 8.2 : 9.0) * strokeScale);
    const fontSizeMeta = round1((labeledPins.length >= 5 ? 7.0 : 7.5) * strokeScale);
    const padX = 7 * strokeScale;
    const padY = 4.5 * strokeScale;
    const lineGap = 2.5 * strokeScale;
    const margin = 8 * strokeScale;
    const gutter = 5 * strokeScale;
    const offset = 10 * strokeScale;

    for (const pin of labeledPins) {
      const title = formatPinTitle(pin.location, isZh);
      const meta = formatPinMeta(pin.location, unitSystem, isZh);
      const titleW = estimateTextWidth(title, fontSizeTitle);
      const metaW = estimateTextWidth(meta, fontSizeMeta);
      const boxW = round1(Math.max(titleW, metaW) + padX * 2 + 4 * strokeScale);
      const boxH = round1(fontSizeTitle + fontSizeMeta + lineGap + padY * 2);

      // Build 12 candidate slots around the pin (near + extended rings)
      const candidates: Array<{ x: number; y: number }> = [
        { x: pin.x + offset, y: pin.y - boxH - offset * 0.6 },
        { x: pin.x - boxW - offset, y: pin.y - boxH - offset * 0.6 },
        { x: pin.x + offset, y: pin.y + offset * 0.7 },
        { x: pin.x - boxW - offset, y: pin.y + offset * 0.7 },
        { x: pin.x - boxW / 2, y: pin.y - boxH - offset * 1.1 },
        { x: pin.x - boxW / 2, y: pin.y + offset * 1.1 },
        { x: pin.x + offset * 1.3, y: pin.y - boxH / 2 },
        { x: pin.x - boxW - offset * 1.3, y: pin.y - boxH / 2 },
        // Extended fallback ring for tight neighbor pairs (e.g. KL + Singapore)
        { x: pin.x + offset * 1.4, y: pin.y - boxH * 1.9 - offset },
        { x: pin.x - boxW - offset * 1.4, y: pin.y + boxH * 0.9 + offset },
        { x: pin.x + offset * 1.4, y: pin.y + boxH * 0.9 + offset },
        { x: pin.x - boxW - offset * 1.4, y: pin.y - boxH * 1.9 - offset },
      ];

      let bestCand = { x: margin, y: margin };
      let bestScore = Infinity;

      for (const raw of candidates) {
        const bx = round1(clamp(raw.x, margin, Math.max(margin, vbW - margin - boxW)));
        const by = round1(clamp(raw.y, margin, Math.max(margin, vbH - margin - boxH)));
        let score = 0;

        // Heavy penalty for overlapping any placed label
        for (const placed of labels) {
          if (boxesOverlap(bx, by, boxW, boxH, placed.boxX, placed.boxY, placed.boxW, placed.boxH, gutter)) {
            score += 10000;
          }
        }

        // Penalty for covering any pin dot
        for (const other of pins) {
          const pinPad = 7 * strokeScale;
          if (
            other.x >= bx - pinPad &&
            other.x <= bx + boxW + pinPad &&
            other.y >= by - pinPad &&
            other.y <= by + boxH + pinPad
          ) {
            score += 1400;
          }
        }

        // Prefer shorter leader line
        const boxCenterX = bx + boxW / 2;
        const boxCenterY = by + boxH / 2;
        const leaderDist = Math.hypot(boxCenterX - pin.x, boxCenterY - pin.y);
        score += leaderDist * 1.2;

        // Slight preference for fanning outward from the pin centroid
        if (labeledPins.length >= 2) {
          const outX = pin.x - centroidX;
          const outY = pin.y - centroidY;
          const dirX = boxCenterX - pin.x;
          const dirY = boxCenterY - pin.y;
          const dot = outX * dirX + outY * dirY;
          if (dot < 0) score += 28 * strokeScale;
        }

        // Penalize edge clamping displacement
        score += (Math.abs(bx - raw.x) + Math.abs(by - raw.y)) * 2.5;

        if (score < bestScore) {
          bestScore = score;
          bestCand = { x: bx, y: by };
        }
      }

      // Final vertical nudge pass if tight cluster still overlapped
      if (bestScore >= 10000) {
        const step = boxH + gutter + 2;
        for (const deltaY of [step, -step, step * 2, -step * 2]) {
          const ny = round1(clamp(bestCand.y + deltaY, margin, Math.max(margin, vbH - margin - boxH)));
          const collides = labels.some((placed) =>
            boxesOverlap(bestCand.x, ny, boxW, boxH, placed.boxX, placed.boxY, placed.boxW, placed.boxH, gutter),
          );
          if (!collides) {
            bestCand = { x: bestCand.x, y: ny };
            break;
          }
        }
      }

      const { anchorX, anchorY } = computeLeaderAnchor(
        pin.x,
        pin.y,
        bestCand.x,
        bestCand.y,
        boxW,
        boxH,
      );

      labels.push({
        id: pin.location.id,
        pinX: pin.x,
        pinY: pin.y,
        boxX: bestCand.x,
        boxY: bestCand.y,
        boxW,
        boxH,
        anchorX,
        anchorY,
        title,
        meta,
        fontSizeTitle,
        fontSizeMeta,
      });
    }
  }

  return {
    landPolygons,
    graticuleLines,
    arcs,
    pins,
    labels,
    isEmpty: locations.length === 0,
  };
}

/**
 * Generates pure SVG inner markup matching RecapWorldMapSvg identically for
 * 1080×1920 PNG and vector SVG exports.
 */
export function buildRecapWorldMapSvgInnerMarkup(params: {
  locations: ReadonlyArray<RecapLocationCluster>;
  paletteId: RecapPosterPaletteId;
  viewBoxWidth: number;
  viewBoxHeight: number;
  unitSystem?: UnitSystem;
  isZh?: boolean;
  compact?: boolean;
  showFrameGuides?: boolean;
  strokeScale?: number;
  clipId?: string;
}): string {
  const {
    locations,
    paletteId,
    viewBoxWidth,
    viewBoxHeight,
    unitSystem = 'metric',
    isZh = false,
    compact = false,
    showFrameGuides = true,
    strokeScale = 1,
    clipId = 'recap-world-map-clip',
  } = params;

  const palette = RECAP_POSTER_PALETTES[paletteId];
  const scene = computeWorldMapScene({
    locations,
    vbW: viewBoxWidth,
    vbH: viewBoxHeight,
    unitSystem,
    isZh,
    compact,
    strokeScale,
  });

  const radius = round1((compact ? 8 : 10) * strokeScale);
  const parts: string[] = [
    `<defs><clipPath id="${clipId}"><rect x="0" y="0" width="${viewBoxWidth}" height="${viewBoxHeight}" rx="${radius}" /></clipPath></defs>`,
    `<g clip-path="url(#${clipId})">`,
    `<rect x="0" y="0" width="${viewBoxWidth}" height="${viewBoxHeight}" rx="${radius}" fill="${palette.bgElevated}" fill-opacity="${palette.isLight ? 0.55 : 0.72}" />`,
  ];

  // Graticule
  for (const g of scene.graticuleLines) {
    parts.push(
      `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" stroke="${palette.graticule}" stroke-width="${round1((g.isEquator ? 1 : 0.75) * strokeScale)}"${g.isEquator ? ` stroke-dasharray="${round1(4 * strokeScale)} ${round1(4 * strokeScale)}"` : ''} />`,
    );
  }

  // Stylized landmass outlines
  for (const poly of scene.landPolygons) {
    parts.push(
      `<polygon points="${poly}" fill="${palette.landFill}" stroke="${palette.landStroke}" stroke-width="${round1(0.85 * strokeScale)}" stroke-linejoin="round" />`,
    );
  }

  // Glowing dashed journey arcs
  for (const arc of scene.arcs) {
    parts.push(
      `<path d="${arc.d}" fill="none" stroke="${palette.accent}" stroke-opacity="0.20" stroke-width="${round1(3.4 * strokeScale)}" stroke-linecap="round" />`,
      `<path d="${arc.d}" fill="none" stroke="${palette.accent}" stroke-opacity="0.78" stroke-width="${round1(1.15 * strokeScale)}" stroke-dasharray="${round1(3.5 * strokeScale)} ${round1(3.2 * strokeScale)}" stroke-linecap="round" />`,
    );
  }

  // Leader stems from pins to callouts
  for (const lbl of scene.labels) {
    parts.push(
      `<line x1="${lbl.pinX}" y1="${lbl.pinY}" x2="${lbl.anchorX}" y2="${lbl.anchorY}" stroke="${palette.accent}" stroke-opacity="0.62" stroke-width="${round1(0.95 * strokeScale)}" />`,
    );
  }

  // Glowing pin needles
  for (const pin of scene.pins) {
    const isPrimary = pin.rank === 0;
    const outerR = round1((compact ? 5.2 : isPrimary ? 8.2 : 6.8) * strokeScale);
    const midR = round1((compact ? 2.6 : isPrimary ? 3.9 : 3.2) * strokeScale);
    const coreR = round1((compact ? 1.1 : 1.55) * strokeScale);
    parts.push(
      `<circle cx="${pin.x}" cy="${pin.y}" r="${outerR}" fill="${palette.accent}" fill-opacity="0.18" />`,
      `<circle cx="${pin.x}" cy="${pin.y}" r="${midR}" fill="${palette.accent}" stroke="${palette.bg}" stroke-width="${round1(0.9 * strokeScale)}" />`,
      `<circle cx="${pin.x}" cy="${pin.y}" r="${coreR}" fill="${palette.bg}" />`,
    );
  }

  // Non-overlapping City / Country callout tags
  for (const lbl of scene.labels) {
    const rx = round1(5 * strokeScale);
    const barW = round1(2.2 * strokeScale);
    const barInset = round1(4 * strokeScale);
    const textX = round1(lbl.boxX + 8.5 * strokeScale);
    const titleY = round1(lbl.boxY + lbl.fontSizeTitle + 4 * strokeScale);
    const metaY = round1(titleY + lbl.fontSizeMeta + 2.4 * strokeScale);
    parts.push(
      `<rect x="${lbl.boxX}" y="${lbl.boxY}" width="${lbl.boxW}" height="${lbl.boxH}" rx="${rx}" fill="${palette.pinBg}" stroke="${palette.pinBorder}" stroke-width="${round1(0.85 * strokeScale)}" />`,
      `<rect x="${round1(lbl.boxX + 3.2 * strokeScale)}" y="${round1(lbl.boxY + barInset)}" width="${barW}" height="${round1(Math.max(6, lbl.boxH - barInset * 2))}" rx="${round1(1.1 * strokeScale)}" fill="${palette.accent}" />`,
      `<text x="${textX}" y="${titleY}" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="${lbl.fontSizeTitle}" font-weight="700" fill="${palette.ink}">${escapeXml(lbl.title)}</text>`,
      `<text x="${textX}" y="${metaY}" font-family="ui-monospace, Menlo, monospace" font-size="${lbl.fontSizeMeta}" font-weight="600" fill="${palette.muted}">${escapeXml(lbl.meta)}</text>`,
    );
  }

  if (scene.isEmpty && !compact) {
    const emptyText = isZh ? '暂无 GPS 足迹定位' : 'NO GPS FOOTPRINTS YET';
    parts.push(
      `<text x="${round1(viewBoxWidth / 2)}" y="${round1(viewBoxHeight / 2 + 4 * strokeScale)}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="${round1(9.5 * strokeScale)}" font-weight="600" letter-spacing="${round1(1.4 * strokeScale)}" fill="${palette.muted}">${escapeXml(emptyText)}</text>`,
    );
  }

  parts.push(`</g>`);

  if (showFrameGuides) {
    parts.push(
      `<rect x="0.5" y="0.5" width="${viewBoxWidth - 1}" height="${viewBoxHeight - 1}" rx="${radius}" fill="none" stroke="${palette.hairline}" stroke-width="${round1(0.9 * strokeScale)}" />`,
    );
  }

  return parts.join('\n');
}

export function RecapWorldMapSvg({
  locations,
  paletteId,
  width,
  height,
  viewBoxWidth,
  viewBoxHeight,
  unitSystem = 'metric',
  isZh = false,
  compact = false,
  showFrameGuides = true,
}: RecapWorldMapSvgProps): React.ReactElement {
  const palette = RECAP_POSTER_PALETTES[paletteId];
  const vbW = viewBoxWidth ?? width;
  const vbH = viewBoxHeight ?? height;
  const clipId = compact ? 'world-map-clip-compact' : 'world-map-clip-main';
  const radius = compact ? 8 : 10;

  const scene = useMemo(
    () =>
      computeWorldMapScene({
        locations,
        vbW,
        vbH,
        unitSystem,
        isZh,
        compact,
        strokeScale: 1,
      }),
    [locations, vbW, vbH, unitSystem, isZh, compact],
  );

  return (
    <View style={[styles.container, { width, height }]}>
      <Svg width={width} height={height} viewBox={`0 0 ${vbW} ${vbH}`}>
        <Defs>
          <ClipPath id={clipId}>
            <Rect x={0} y={0} width={vbW} height={vbH} rx={radius} />
          </ClipPath>
        </Defs>

        <G clipPath={`url(#${clipId})`}>
          <Rect
            x={0}
            y={0}
            width={vbW}
            height={vbH}
            rx={radius}
            fill={palette.bgElevated}
            fillOpacity={palette.isLight ? 0.55 : 0.72}
          />

          {/* Subtle Cartographic Graticule */}
          {scene.graticuleLines.map((g, idx) => (
            <Line
              key={`grat-${idx}`}
              x1={g.x1}
              y1={g.y1}
              x2={g.x2}
              y2={g.y2}
              stroke={palette.graticule}
              strokeWidth={g.isEquator ? 1 : 0.75}
              strokeDasharray={g.isEquator ? '4 4' : undefined}
            />
          ))}

          {/* Stylized Offline Landmasses */}
          {scene.landPolygons.map((points, idx) => (
            <Polygon
              key={`land-${idx}`}
              points={points}
              fill={palette.landFill}
              stroke={palette.landStroke}
              strokeWidth={0.85}
              strokeLinejoin="round"
            />
          ))}

          {/* Glowing Dashed Journey Arcs */}
          {scene.arcs.map((arc, idx) => (
            <G key={`arc-${idx}`}>
              <Path
                d={arc.d}
                fill="none"
                stroke={palette.accent}
                strokeOpacity={0.2}
                strokeWidth={3.4}
                strokeLinecap="round"
              />
              <Path
                d={arc.d}
                fill="none"
                stroke={palette.accent}
                strokeOpacity={0.78}
                strokeWidth={1.15}
                strokeDasharray="3.5 3.2"
                strokeLinecap="round"
              />
            </G>
          ))}

          {/* Leader Stems */}
          {scene.labels.map((lbl) => (
            <Line
              key={`stem-${lbl.id}`}
              x1={lbl.pinX}
              y1={lbl.pinY}
              x2={lbl.anchorX}
              y2={lbl.anchorY}
              stroke={palette.accent}
              strokeOpacity={0.62}
              strokeWidth={0.95}
            />
          ))}

          {/* Map Pin Needles */}
          {scene.pins.map((pin) => {
            const isPrimary = pin.rank === 0;
            return (
              <G key={`pin-${pin.location.id}`}>
                <Circle
                  cx={pin.x}
                  cy={pin.y}
                  r={compact ? 5.2 : isPrimary ? 8.2 : 6.8}
                  fill={palette.accent}
                  fillOpacity={0.18}
                />
                <Circle
                  cx={pin.x}
                  cy={pin.y}
                  r={compact ? 2.6 : isPrimary ? 3.9 : 3.2}
                  fill={palette.accent}
                  stroke={palette.bg}
                  strokeWidth={0.9}
                />
                <Circle
                  cx={pin.x}
                  cy={pin.y}
                  r={compact ? 1.1 : 1.55}
                  fill={palette.bg}
                />
              </G>
            );
          })}

          {/* Non-overlapping City / Country Callout Tags */}
          {scene.labels.map((lbl) => (
            <G key={`lbl-${lbl.id}`}>
              <Rect
                x={lbl.boxX}
                y={lbl.boxY}
                width={lbl.boxW}
                height={lbl.boxH}
                rx={5}
                fill={palette.pinBg}
                stroke={palette.pinBorder}
                strokeWidth={0.85}
              />
              <Rect
                x={lbl.boxX + 3.2}
                y={lbl.boxY + 4}
                width={2.2}
                height={Math.max(6, lbl.boxH - 8)}
                rx={1.1}
                fill={palette.accent}
              />
              <SvgText
                x={lbl.boxX + 8.5}
                y={lbl.boxY + lbl.fontSizeTitle + 4}
                fontSize={lbl.fontSizeTitle}
                fontWeight="700"
                fill={palette.ink}
              >
                {lbl.title}
              </SvgText>
              <SvgText
                x={lbl.boxX + 8.5}
                y={lbl.boxY + lbl.fontSizeTitle + lbl.fontSizeMeta + 6.4}
                fontSize={lbl.fontSizeMeta}
                fontWeight="600"
                fill={palette.muted}
              >
                {lbl.meta}
              </SvgText>
            </G>
          ))}

          {scene.isEmpty && !compact ? (
            <SvgText
              x={vbW / 2}
              y={vbH / 2 + 4}
              textAnchor="middle"
              fontSize={9.5}
              fontWeight="600"
              letterSpacing={1.4}
              fill={palette.muted}
            >
              {isZh ? '暂无 GPS 足迹定位' : 'NO GPS FOOTPRINTS YET'}
            </SvgText>
          ) : null}
        </G>

        {showFrameGuides ? (
          <Rect
            x={0.5}
            y={0.5}
            width={vbW - 1}
            height={vbH - 1}
            rx={radius}
            fill="none"
            stroke={palette.hairline}
            strokeWidth={0.9}
          />
        ) : null}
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
