import { describe, expect, it } from 'vitest';
import {
  WORLD_CITIES,
  WORLD_LANDMASS_OUTLINES,
  buildRecapSummary,
  clusterActivityLocations,
  projectStackedRoutes,
  resolveLocationForLatLon,
  type ActivityRecord,
  type AthleteProfile,
  type TrackPoint,
} from '../src';

const BASE_PROFILE: AthleteProfile = {
  id: 'athlete-v2',
  displayName: 'Lin',
  unitSystem: 'metric',
  locale: 'zh-CN',
  fitnessVdot: 50,
  thresholdPaceSecPerKm: 255,
  restingHr: 52,
  maxHr: 192,
  gender: 'male',
  allowOsAiDirectWrite: false,
  updatedAt: '2026-12-30T08:00:00.000Z',
};

function makeTrack(
  startMs: number,
  lat0: number,
  lon0: number,
  dLat: number,
  dLon: number,
  count = 20,
): TrackPoint[] {
  const pts: TrackPoint[] = [];
  let cum = 0;
  for (let i = 0; i < count; i++) {
    const lat = lat0 + i * dLat;
    const lon = lon0 + i * dLon;
    if (i > 0) {
      const dy = (lat - pts[i - 1]!.lat!) * 111_320;
      const dx = (lon - pts[i - 1]!.lon!) * 111_320 * Math.cos((lat * Math.PI) / 180);
      cum += Math.hypot(dx, dy);
    }
    pts.push({
      seq: i,
      timestampMs: startMs + i * 30_000,
      lat,
      lon,
      cumDistanceM: cum,
    });
  }
  return pts;
}

function makeRun(overrides: Partial<ActivityRecord>): ActivityRecord {
  return {
    id: 'run-1',
    source: 'phone_gps',
    title: 'Easy Run',
    startedAt: '2026-06-10T07:00:00.000Z',
    endedAt: '2026-06-10T07:50:00.000Z',
    elapsedSec: 3000,
    movingSec: 3000,
    distanceMeters: 10_000,
    avgPaceSecPerKm: 300,
    elevationGainMeters: 40,
    elevationLossMeters: 38,
    laps: [],
    ...overrides,
  };
}

describe('worldGeoData & offline pin resolution', () => {
  it('provides compact global city gazetteer and landmass outlines', () => {
    expect(WORLD_CITIES.length).toBeGreaterThanOrEqual(120);
    expect(WORLD_LANDMASS_OUTLINES.length).toBeGreaterThanOrEqual(10);
    const totalVertices = WORLD_LANDMASS_OUTLINES.reduce((acc, loop) => acc + loop.length, 0);
    expect(totalVertices).toBeGreaterThanOrEqual(120);
    expect(totalVertices).toBeLessThanOrEqual(320);

    expect(resolveLocationForLatLon(31.23, 121.47)).toMatchObject({
      cityZh: '上海',
      cityEn: 'Shanghai',
      countryCode: 'CN',
      matchedCity: true,
    });
    expect(resolveLocationForLatLon(35.68, 139.65)).toMatchObject({
      cityZh: '东京',
      cityEn: 'Tokyo',
      countryCode: 'JP',
      matchedCity: true,
    });
    expect(resolveLocationForLatLon(3.14, 101.69)).toMatchObject({
      cityZh: '吉隆坡',
      cityEn: 'Kuala Lumpur',
      countryCode: 'MY',
      matchedCity: true,
    });
    expect(resolveLocationForLatLon(1.35, 103.82)).toMatchObject({
      cityZh: '新加坡',
      cityEn: 'Singapore',
      countryCode: 'SG',
      matchedCity: true,
    });
    expect(resolveLocationForLatLon(51.51, -0.13)).toMatchObject({
      cityZh: '伦敦',
      cityEn: 'London',
      countryCode: 'GB',
      matchedCity: true,
    });

    // Country bounding box fallback outside metro area
    const ruralChina = resolveLocationForLatLon(40.0, 96.0);
    expect(ruralChina.matchedCity).toBe(false);
    expect(ruralChina.countryCode).toBe('CN');
    expect(ruralChina.countryZh).toBe('中国');
  });
});

describe('Recap Studio v2 (overlay modes, world footprint, templates, rhythm bars)', () => {
  const multiCityRuns: ActivityRecord[] = [
    ...Array.from({ length: 5 }, (_, i) =>
      makeRun({
        id: `sh-${i}`,
        startedAt: `2026-03-${String(i + 2).padStart(2, '0')}T07:00:00.000Z`,
        distanceMeters: 10_000,
        movingSec: 3000,
        avgPaceSecPerKm: 300,
        trackpoints: makeTrack(
          Date.parse(`2026-03-${String(i + 2).padStart(2, '0')}T07:00:00.000Z`),
          31.23 + i * 0.004,
          121.47,
          0.0008,
          0.0005,
        ),
      }),
    ),
    makeRun({
      id: 'tyo-1',
      startedAt: '2026-05-12T06:00:00.000Z',
      distanceMeters: 15_000,
      movingSec: 4200,
      avgPaceSecPerKm: 280,
      trackpoints: makeTrack(
        Date.parse('2026-05-12T06:00:00.000Z'),
        35.6762,
        139.6503,
        0.0009,
        -0.0006,
      ),
    }),
    makeRun({
      id: 'kl-1',
      startedAt: '2026-10-08T06:30:00.000Z',
      distanceMeters: 8_000,
      movingSec: 2560,
      avgPaceSecPerKm: 320,
      trackpoints: makeTrack(
        Date.parse('2026-10-08T06:30:00.000Z'),
        3.139,
        101.6869,
        -0.0007,
        0.0007,
      ),
    }),
  ];

  it('compares geo_actual (filters outliers) vs shape_stack (includes all cities, centered)', () => {
    const summary = buildRecapSummary({
      period: 'year',
      year: 2026,
      activities: multiCityRuns,
      prs: [],
      shoes: [],
      profile: BASE_PROFILE,
      heatmapWidth: 320,
      heatmapHeight: 320,
      heatmapPadding: 16,
    });

    // geo_actual keeps dominant Shanghai cluster (5) and marks Tokyo + KL as excluded outliers (2)
    expect(summary.heatmap.includedRunCount).toBe(5);
    expect(summary.heatmap.excludedOutlierCount).toBe(2);
    expect(summary.heatmapRoutes).toHaveLength(5);

    // shape_stack includes ALL 7 routes across Shanghai + Tokyo + KL with 0 outliers
    expect(summary.stackedHeatmap.includedRunCount).toBe(7);
    expect(summary.stackedHeatmap.excludedOutlierCount).toBe(0);
    expect(summary.stackedHeatmap.routes).toHaveLength(7);

    // Independent stacked projection in [0, 1] x [0, 1] stays centered in bounds
    const stackedUnit = projectStackedRoutes(multiCityRuns, 1, 1, 0);
    expect(stackedUnit).toHaveLength(7);
    for (const poly of stackedUnit) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const pt of poly.points) {
        expect(pt.x).toBeGreaterThanOrEqual(0);
        expect(pt.x).toBeLessThanOrEqual(1);
        expect(pt.y).toBeGreaterThanOrEqual(0);
        expect(pt.y).toBeLessThanOrEqual(1);
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
      // Route center is centered at (0.5, 0.5)
      expect((minX + maxX) / 2).toBeCloseTo(0.5, 1);
      expect((minY + maxY) / 2).toBeCloseTo(0.5, 1);
    }

    // routeOverlayMode: 'shape_stack' swaps top-level heatmapRoutes cleanly
    const stackedSummary = buildRecapSummary({
      period: 'year',
      year: 2026,
      activities: multiCityRuns,
      prs: [],
      shoes: [],
      profile: BASE_PROFILE,
      routeOverlayMode: 'shape_stack',
    });
    expect(stackedSummary.heatmapRoutes).toHaveLength(7);
  });

  it('clusters multi-country pins and recommends world_footprint template', () => {
    const clusters = clusterActivityLocations(multiCityRuns);
    expect(clusters).toHaveLength(3);
    expect(clusters[0]!.cityEn).toBe('Shanghai');
    expect(clusters[0]!.runCount).toBe(5);
    expect(clusters[1]!.cityEn).toBe('Tokyo');
    expect(clusters[2]!.cityEn).toBe('Kuala Lumpur');

    const summary = buildRecapSummary({
      period: 'year',
      year: 2026,
      activities: multiCityRuns,
      prs: [],
      shoes: [],
      profile: BASE_PROFILE,
    });
    expect(summary.distinctCityCount).toBe(3);
    expect(summary.distinctCountryCount).toBe(3);
    expect(summary.countriesZh).toEqual(['中国', '日本', '马来西亚']);
    expect(summary.countriesEn).toEqual(['China', 'Japan', 'Malaysia']);
    expect(summary.recommendedTemplate).toBe('world_footprint');
    expect(summary.longestRunKm).toBe(15);
    expect(summary.fastestPaceSecPerKm).toBe(280);

    // Year rhythmBars sum matches total distance (73 km)
    expect(summary.rhythmBars).toHaveLength(12);
    const barSumKm = summary.rhythmBars.reduce((acc, b) => acc + b.distanceKm, 0);
    expect(barSumKm).toBeCloseTo(summary.totalDistanceMeters / 1000, 1);
    expect(summary.rhythmBars[2]!.distanceKm).toBe(50); // Mar: 5 * 10km
    expect(summary.rhythmBars[4]!.distanceKm).toBe(15); // May: 15km
    expect(summary.rhythmBars[9]!.distanceKm).toBe(8);  // Oct: 8km
  });

  it('recommends milestone_magazine for treadmill-only runs, minimal_postcard for single-city week, and heatmap_editorial for single-city month', () => {
    const treadmillRuns = [
      makeRun({ id: 'tm-1', startedAt: '2026-12-01T12:00:00.000Z', distanceMeters: 5000, movingSec: 1500, avgPaceSecPerKm: 300 }),
      makeRun({ id: 'tm-2', startedAt: '2026-12-10T12:00:00.000Z', distanceMeters: 7000, movingSec: 2030, avgPaceSecPerKm: 290 }),
    ];
    const tmSummary = buildRecapSummary({
      period: 'month',
      year: 2026,
      month: 12,
      activities: treadmillRuns,
      prs: [],
      shoes: [],
      profile: BASE_PROFILE,
    });
    expect(tmSummary.gpsActivityCount).toBe(0);
    expect(tmSummary.recommendedTemplate).toBe('milestone_magazine');
    expect(tmSummary.rhythmBars.reduce((acc, b) => acc + b.distanceKm, 0)).toBeCloseTo(12, 1);

    const singleCityWeek = [
      makeRun({
        id: 'w-1',
        startedAt: '2026-12-22T07:00:00.000Z',
        distanceMeters: 8000,
        trackpoints: makeTrack(Date.parse('2026-12-22T07:00:00.000Z'), 31.23, 121.47, 0.0006, 0.0006),
      }),
      makeRun({
        id: 'w-2',
        startedAt: '2026-12-25T07:00:00.000Z',
        distanceMeters: 12000,
        trackpoints: makeTrack(Date.parse('2026-12-25T07:00:00.000Z'), 31.231, 121.471, 0.0005, 0.0007),
      }),
    ];
    const weekSummary = buildRecapSummary({
      period: 'week',
      referenceDateIso: '2026-12-26T08:00:00.000Z',
      activities: singleCityWeek,
      prs: [],
      shoes: [],
      profile: BASE_PROFILE,
    });
    expect(weekSummary.recommendedTemplate).toBe('minimal_postcard');
    expect(weekSummary.rhythmBars).toHaveLength(7);
    expect(weekSummary.rhythmBars.reduce((acc, b) => acc + b.distanceKm, 0)).toBeCloseTo(20, 1);

    const monthSummary = buildRecapSummary({
      period: 'month',
      year: 2026,
      month: 12,
      activities: singleCityWeek,
      prs: [],
      shoes: [],
      profile: BASE_PROFILE,
    });
    expect(monthSummary.recommendedTemplate).toBe('heatmap_editorial');
    expect(monthSummary.rhythmBars.reduce((acc, b) => acc + b.distanceKm, 0)).toBeCloseTo(20, 1);
  });
});
