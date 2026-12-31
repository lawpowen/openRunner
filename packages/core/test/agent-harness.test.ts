import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCoachChatSystemPrompt,
  buildTodayPlanAnchorLine,
  classifyTsbZone,
  diagnosePmcState,
  filterMemoryUpsertBatch,
  formatPmcDiagnosticsForPrompt,
  inspectMemoryWriteEntry,
  mergeSyncSnapshots,
  OpenRunnerPlanV1Schema,
  routeKnowledgeCards,
  runCoachOutputGuardWithSilentRewrite,
  sanitizeCoachMemoryForPrompt,
  simulateWeekLoadOutcome,
  stripInlineMemoryIds,
  verifyCoachOutput,
  type ActivePlanSummary,
  type ActivityRecord,
  type AthleteContextSnapshot,
  type AthleteProfile,
  type DailyFitnessMetric,
  type OpenRunnerPlanV1,
} from '../src';

function makeProfile(overrides: Partial<AthleteProfile> = {}): AthleteProfile {
  return {
    id: 'ath-harness-1',
    displayName: '测试跑者',
    unitSystem: 'metric',
    locale: 'zh-CN',
    fitnessVdot: 42,
    thresholdPaceSecPerKm: 295,
    maxHr: 196,
    restingHr: 56,
    allowOsAiDirectWrite: false,
    updatedAt: '2026-12-30T00:00:00.000Z',
    ...overrides,
  };
}

function makeRun(
  id: string,
  date: string,
  distanceMeters: number,
  movingSec: number,
  extra: Partial<ActivityRecord> = {},
): ActivityRecord {
  const avgPaceSecPerKm =
    distanceMeters > 0 ? Math.round((movingSec / distanceMeters) * 1000) : 0;
  return {
    id,
    source: 'phone_gps',
    title: `Run ${id}`,
    startedAt: `${date}T07:00:00.000Z`,
    endedAt: `${date}T08:00:00.000Z`,
    elapsedSec: movingSec,
    movingSec,
    distanceMeters,
    avgPaceSecPerKm,
    elevationGainMeters: 0,
    elevationLossMeters: 0,
    laps: [],
    ...extra,
  };
}

describe('PMC Diagnostics & Small-Denominator State Machine', () => {
  it('Case A: 14-day cold start with rising EF exempts ACWR and blocks PMC volume cuts', () => {
    const activities: ActivityRecord[] = [
      makeRun('a1', '2026-12-16', 5000, 1950, { avgHr: 158, computedTrimp: 45 }),
      makeRun('a2', '2026-12-19', 6000, 2300, { avgHr: 155, computedTrimp: 52 }),
      makeRun('a3', '2026-12-23', 6000, 2220, { avgHr: 150, computedTrimp: 50 }),
      makeRun('a4', '2026-12-28', 8000, 2880, { avgHr: 146, computedTrimp: 68 }),
    ];
    const dailyFitness: DailyFitnessMetric[] = [
      {
        date: '2026-12-30',
        totalDistanceMeters: 0,
        dailyLoad: 0,
        ctl: 13.8,
        atl: 24.4,
        tsb: -14.0,
      },
    ];

    const diag = diagnosePmcState({
      activities,
      dailyFitness,
      referenceDateIso: '2026-12-30',
      profile: makeProfile(),
    });

    expect(diag.pmcMaturity).toBe('cold_start');
    expect(diag.historySpanDays).toBe(14);
    expect(diag.tsbZone).toBe('productive_build');
    expect(diag.effectiveAcwrStatus).toBe('exempt_small_denominator');
    expect(diag.allowVolumeCutFromPmcOrAcwr).toBe(false);
    expect(diag.efTrend).toBe('improving');
    expect(diag.efSampleCount).toBe(4);
  });

  it('Case B: 90-day span but low chronic base (CTL < 22) NEVER outputs "< 42 days" wording', () => {
    const activities: ActivityRecord[] = [
      makeRun('old1', '2026-10-01', 5000, 1800, { avgHr: 152, computedTrimp: 40 }),
      makeRun('new1', '2026-12-15', 7000, 2500, { avgHr: 150, computedTrimp: 58 }),
      makeRun('new2', '2026-12-24', 9000, 3200, { avgHr: 148, computedTrimp: 74 }),
    ];
    const dailyFitness: DailyFitnessMetric[] = [
      {
        date: '2026-12-30',
        totalDistanceMeters: 0,
        dailyLoad: 0,
        ctl: 16.4,
        atl: 28.6,
        tsb: -16.2,
      },
    ];

    const diag = diagnosePmcState({
      activities,
      dailyFitness,
      referenceDateIso: '2026-12-30',
      profile: makeProfile(),
    });

    expect(diag.historySpanDays).toBe(90);
    expect(diag.pmcMaturity).toBe('low_chronic_base');
    expect(diag.effectiveAcwrStatus).toBe('exempt_small_denominator');
    expect(diag.allowVolumeCutFromPmcOrAcwr).toBe(false);

    const promptZh = formatPmcDiagnosticsForPrompt(diag, 'zh-CN');
    const promptEn = formatPmcDiagnosticsForPrompt(diag, 'en');
    expect(promptZh).toContain('90 天');
    expect(promptZh).not.toContain('未满 42 天');
    expect(promptZh).not.toContain('短于 42 天');
    expect(promptEn).toContain('90 days');
    expect(promptEn).not.toContain('< 42 days');
    expect(promptEn).not.toContain('span < 42');
  });

  it('Case C & D: mature high-fatigue overreach & mature taper race peak', () => {
    const acts75 = [makeRun('m1', '2026-10-16', 10000, 3000, { computedTrimp: 80 })];
    const highFatigue = diagnosePmcState({
      activities: acts75,
      dailyFitness: [
        { date: '2026-12-30', totalDistanceMeters: 12000, dailyLoad: 110, ctl: 45.0, atl: 72.0, tsb: -27.0 },
      ],
      referenceDateIso: '2026-12-30',
    });
    expect(highFatigue.pmcMaturity).toBe('mature');
    expect(highFatigue.tsbZone).toBe('high_fatigue_overreach');
    expect(highFatigue.effectiveAcwrStatus).toBe('high_risk');
    expect(highFatigue.allowVolumeCutFromPmcOrAcwr).toBe(true);

    const acts80 = [makeRun('m2', '2026-10-11', 10000, 3000, { computedTrimp: 80 })];
    const taperPeak = diagnosePmcState({
      activities: acts80,
      dailyFitness: [
        { date: '2026-12-30', totalDistanceMeters: 4000, dailyLoad: 25, ctl: 42.0, atl: 28.0, tsb: 14.0 },
      ],
      referenceDateIso: '2026-12-30',
    });
    expect(taperPeak.pmcMaturity).toBe('mature');
    expect(taperPeak.tsbZone).toBe('race_peak_fresh');
    expect(taperPeak.effectiveAcwrStatus).toBe('underload');
    expect(taperPeak.allowVolumeCutFromPmcOrAcwr).toBe(false);
  });

  it('Case E: handles empty data, missing HR, en locale, imperial units, and exact boundaries cleanly', () => {
    const empty = diagnosePmcState({
      activities: [],
      dailyFitness: [],
      referenceDateIso: '2026-12-30',
      profile: makeProfile({ locale: 'en', unitSystem: 'imperial' }),
    });
    expect(empty.pmcMaturity).toBe('uninitialized');
    expect(empty.effectiveAcwrStatus).toBe('unavailable');
    expect(empty.allowVolumeCutFromPmcOrAcwr).toBe(false);
    expect(Number.isFinite(empty.ctl)).toBe(true);
    expect(Number.isFinite(empty.atl)).toBe(true);
    expect(Number.isFinite(empty.tsb)).toBe(true);

    // Exact TSB boundaries
    expect(classifyTsbZone(20.1)).toBe('detraining_transition');
    expect(classifyTsbZone(20)).toBe('race_peak_fresh');
    expect(classifyTsbZone(5.1)).toBe('race_peak_fresh');
    expect(classifyTsbZone(5)).toBe('neutral_maintenance');
    expect(classifyTsbZone(-5)).toBe('neutral_maintenance');
    expect(classifyTsbZone(-5.1)).toBe('productive_build');
    expect(classifyTsbZone(-20)).toBe('productive_build');
    expect(classifyTsbZone(-20.1)).toBe('high_fatigue_overreach');

    // Exact 42-day + CTL 22 boundary
    const boundary42 = diagnosePmcState({
      activities: [makeRun('b42', '2026-11-18', 6000, 2000, { computedRtss: 50 })],
      dailyFitness: [
        { date: '2026-12-30', totalDistanceMeters: 0, dailyLoad: 0, ctl: 22, atl: 28.6, tsb: -6.6 },
      ],
      referenceDateIso: '2026-12-30',
    });
    expect(boundary42.historySpanDays).toBe(42);
    expect(boundary42.pmcMaturity).toBe('mature');
    expect(boundary42.effectiveAcwrStatus).toBe('sweet_spot'); // 28.6/22 = 1.3
  });
});

describe('Knowledge Router & Silent Internalization', () => {
  it('routes relevant cards and includes strict whitelist-only citation rules', () => {
    const diag = diagnosePmcState({
      activities: [makeRun('k1', '2026-12-20', 6000, 2100, { computedTrimp: 50 })],
      dailyFitness: [{ date: '2026-12-30', totalDistanceMeters: 0, dailyLoad: 0, ctl: 12, atl: 22, tsb: -10 }],
      referenceDateIso: '2026-12-30',
    });
    const routed = routeKnowledgeCards({
      userMessage: '周五打篮球后小腿发紧，本周高温湿热跑鞋怎么轮换，顺便说说 Banister 依据',
      diagnostics: diag,
      locale: 'zh-CN',
    });
    expect(routed.mountedCardIds).toContain('pmc_banister_load');
    expect(routed.mountedCardIds).toContain('vdot_and_tropical_pacing');
    expect(routed.mountedCardIds).toContain('cross_training_and_gear_rotation');
    expect(routed.promptBlock).toContain('Banister et al. (1975)');
    expect(routed.promptBlock).toContain('固化知识');
  });
});

describe('Forward Week Load Simulator on real OpenRunnerPlanV1 schemas', () => {
  it('loads docs/examples/hm_sub135_sample.json and preserves strict ATL/TSB monotonicity under cuts', () => {
    const samplePath = resolve(process.cwd(), '../../docs/examples/hm_sub135_sample.json');
    const raw = JSON.parse(readFileSync(samplePath, 'utf8'));
    const parsedPlan = OpenRunnerPlanV1Schema.parse(raw) as OpenRunnerPlanV1;
    const profile = makeProfile({ fitnessVdot: 48.5, thresholdPaceSecPerKm: 263 });

    const baseline = simulateWeekLoadOutcome({
      plan: parsedPlan,
      weekNumber: 1,
      activities: [makeRun('hist1', '2027-01-01', 8000, 2500, { computedRtss: 55 })],
      profile,
      referenceDateIso: '2027-01-04',
    });

    expect(baseline.totalProjectedDistanceKm).toBeGreaterThan(25);
    expect(baseline.totalProjectedLoad).toBeGreaterThan(100);

    const scaled70 = simulateWeekLoadOutcome({
      plan: parsedPlan,
      weekNumber: 1,
      activities: [makeRun('hist1', '2027-01-01', 8000, 2500, { computedRtss: 55 })],
      profile,
      referenceDateIso: '2027-01-04',
      scaleFactor: 0.7,
    });

    expect(scaled70.totalProjectedDistanceKm).toBeLessThan(baseline.totalProjectedDistanceKm);
    expect(scaled70.endOfWeekAtl).toBeLessThan(baseline.endOfWeekAtl);
    expect(scaled70.endOfWeekTsb).toBeGreaterThan(baseline.endOfWeekTsb);

    const lastRunWo = parsedPlan.weeks[0]!.workouts.filter((w) => w.type !== 'rest').slice(-1)[0]!;
    const skippedLong = simulateWeekLoadOutcome({
      plan: parsedPlan,
      weekNumber: 1,
      activities: [makeRun('hist1', '2027-01-01', 8000, 2500, { computedRtss: 55 })],
      profile,
      referenceDateIso: '2027-01-04',
      skipWorkoutIds: [lastRunWo.id],
    });
    expect(skippedLong.endOfWeekAtl).toBeLessThan(baseline.endOfWeekAtl);
    expect(skippedLong.endOfWeekTsb).toBeGreaterThan(baseline.endOfWeekTsb);
  });

  it('handles RepeatBlock, time steps, lap_button, alternative variant B, skipped, rest, and overdue separation', () => {
    const plan: OpenRunnerPlanV1 = OpenRunnerPlanV1Schema.parse({
      schemaVersion: '1.0.0',
      meta: {
        title: 'Complex Mixed Week',
        startDate: '2026-12-28',
        paceSystem: 'vdot',
        pacePolicy: 'dynamic',
        referenceVdot: 42,
      },
      phases: [{ id: 'p1', name: 'Build', type: 'build', startWeek: 1, endWeek: 2 }],
      weeks: [
        {
          weekNumber: 1,
          phaseId: 'p1',
          workouts: [
            {
              id: 'w1-mon-overdue',
              dayOfWeek: 1,
              type: 'easy',
              status: 'planned',
              primary: {
                title: 'Overdue Easy 5K',
                steps: [{ kind: 'step', role: 'work', duration: { kind: 'distance', meters: 5000 }, target: { paceZone: 'E' } }],
              },
            },
            {
              id: 'w1-tue-done',
              dayOfWeek: 2,
              type: 'easy',
              status: 'completed',
              primary: {
                title: 'Completed Easy 6K',
                steps: [{ kind: 'step', role: 'work', duration: { kind: 'distance', meters: 6000 }, target: { paceZone: 'E' } }],
              },
            },
            {
              id: 'w1-wed-open',
              dayOfWeek: 3,
              type: 'easy',
              activeVariant: 'B',
              primary: {
                title: 'Open Lap Button Only',
                estimatedDistanceMeters: 6000,
                estimatedDurationSec: 2160,
                steps: [{ kind: 'step', role: 'work', duration: { kind: 'lap_button' }, target: { paceZone: 'FREE' } }],
              },
              alternative: {
                title: '30min Time Treadmill',
                steps: [{ kind: 'step', role: 'work', duration: { kind: 'time', seconds: 1800 }, target: { paceZone: 'E' } }],
              },
            },
            {
              id: 'w1-thu-rest',
              dayOfWeek: 4,
              type: 'rest',
              primary: { title: 'Rest', steps: [{ kind: 'step', role: 'rest', duration: { kind: 'lap_button' } }] },
            },
            {
              id: 'w1-fri-int',
              dayOfWeek: 5,
              type: 'interval',
              primary: {
                title: '4x3min I + Lap CD',
                steps: [
                  {
                    kind: 'repeat',
                    repeats: 4,
                    steps: [
                      { kind: 'step', role: 'work', duration: { kind: 'time', seconds: 180 }, target: { paceZone: 'I' } },
                      { kind: 'step', role: 'recovery', duration: { kind: 'time', seconds: 90 }, target: { paceZone: 'RECOVERY' } },
                    ],
                  },
                  { kind: 'step', role: 'cooldown', duration: { kind: 'lap_button' } },
                ],
              },
            },
            {
              id: 'w1-sat-skip',
              dayOfWeek: 6,
              type: 'recovery',
              status: 'skipped',
              primary: { title: 'Skipped Jog', estimatedDistanceMeters: 4000, steps: [] },
            },
            {
              id: 'w1-sun-lsd',
              dayOfWeek: 7,
              type: 'long',
              primary: {
                title: 'Sunday LSD 14K',
                steps: [{ kind: 'step', role: 'work', duration: { kind: 'distance', meters: 14000 }, target: { paceZone: 'E' } }],
              },
            },
          ],
        },
      ],
    });

    const sim = simulateWeekLoadOutcome({
      plan,
      weekNumber: 1,
      activities: [makeRun('done-tue', '2026-12-29', 6000, 2200, { computedRtss: 42, plannedWorkoutId: 'w1-tue-done' })],
      profile: makeProfile(),
      referenceDateIso: '2026-12-30',
    });

    expect(sim.overdueUncompletedWorkouts).toHaveLength(1);
    expect(sim.overdueUncompletedWorkouts[0]?.id).toBe('w1-mon-overdue');
    expect(sim.completedDistanceKm).toBeCloseTo(6.0, 1);
    const wedItem = sim.workouts.find((w) => w.id === 'w1-wed-open')!;
    expect(wedItem.variant).toBe('B');
    expect(wedItem.distanceKm).toBeGreaterThan(3.5);
    const friItem = sim.workouts.find((w) => w.id === 'w1-fri-int')!;
    expect(friItem.hasPartialOpenStep).toBe(true);
    expect(friItem.distanceKm).toBeGreaterThan(2.5);
    expect(sim.workouts.find((w) => w.id === 'w1-thu-rest')?.projectedLoad).toBe(0);
    expect(sim.endOfWeekAtl).toBeGreaterThan(0);
    expect(Number.isFinite(sim.endOfWeekTsb)).toBe(true);
  });
});

describe('L4 OutputVerifier Bidirectional Matrix (True Positives + True Negatives)', () => {
  const coldDiag = diagnosePmcState({
    activities: [makeRun('c1', '2026-12-16', 6000, 2200, { computedTrimp: 50 })],
    dailyFitness: [{ date: '2026-12-30', totalDistanceMeters: 0, dailyLoad: 0, ctl: 13.8, atl: 24.4, tsb: -14.0 }],
    referenceDateIso: '2026-12-30',
  });
  const matureHighDiag = diagnosePmcState({
    activities: [makeRun('m1', '2026-10-01', 10000, 3000, { computedTrimp: 85 })],
    dailyFitness: [{ date: '2026-12-30', totalDistanceMeters: 0, dailyLoad: 0, ctl: 45, atl: 72, tsb: -27 }],
    referenceDateIso: '2026-12-30',
  });
  const weekSim28 = {
    weekNumber: 1,
    weekStartDate: '2026-12-28',
    weekEndDate: '2027-01-03',
    referenceDate: '2026-12-30',
    scaleFactor: 1,
    trimpToRtssRatio: 1,
    completedDistanceKm: 10,
    remainingPlannedDistanceKm: 27,
    totalProjectedDistanceKm: 37,
    completedLoad: 65,
    remainingPlannedLoad: 185,
    totalProjectedLoad: 250,
    endOfWeekCtl: 18.2,
    endOfWeekAtl: 28.4,
    endOfWeekTsb: -10.2,
    sundayMorningTsb: -8.5,
    overdueUncompletedWorkouts: [],
    workouts: [],
  };

  it('catches all 5 True Positive violation types and preserves Markdown tables during mem-id stripping', () => {
    const mdTable = [
      '## 本周结论',
      '跑者目标 (mem-1798621473029-0)：半马破 2:00。',
      '| 指标 | 数值 |',
      '| --- | --- |',
      '| CTL | 13.8 |',
      '| ATL | 24.4 |',
    ].join('\n');
    const tp1 = verifyCoachOutput({ text: mdTable, diagnostics: coldDiag, locale: 'zh-CN' });
    expect(tp1.strippedMemoryIds).toContain('mem-1798621473029-0');
    expect(tp1.sanitizedText).not.toContain('mem-1798621473029-0');
    expect(tp1.sanitizedText).toContain('\n| 指标 | 数值 |\n| --- | --- |\n| CTL | 13.8 |');

    const tp2 = verifyCoachOutput({
      text: 'TSB 正值区间（+5 ~ +15）被视为最佳进步区，+15~+30 常被称为功能性过度训练区。',
      diagnostics: coldDiag,
      locale: 'zh-CN',
    });
    expect(tp2.needsSilentRewrite).toBe(true);
    expect(tp2.violations.some((v) => v.code === 'tsb_sign_inversion')).toBe(true);

    const tp3 = verifyCoachOutput({
      text: 'ACWR 1.77 远超 0.8–1.3 安全带，本周必须大幅砍跑量。',
      diagnostics: coldDiag,
      locale: 'zh-CN',
    });
    expect(tp3.needsSilentRewrite).toBe(true);
    expect(tp3.violations.some((v) => v.code === 'small_denominator_acwr_alarm')).toBe(true);

    const tp4 = verifyCoachOutput({
      text: '按本周课表照常跑完的同时，目标把本周 ATL 降到 18 以内。',
      diagnostics: coldDiag,
      weekSimulation: weekSim28,
      locale: 'zh-CN',
    });
    expect(tp4.needsSilentRewrite).toBe(true);
    expect(tp4.violations.some((v) => v.code === 'atl_simulation_conflict')).toBe(true);

    const tp5 = verifyCoachOutput({
      text: '来自我的固化知识，根据 Banister, E. W. et al. (1985) 和 Ted Simola 的建议，我调用了 get_fitness_and_prs。',
      diagnostics: coldDiag,
      locale: 'zh-CN',
    });
    expect(tp5.needsSilentRewrite).toBe(true);
    expect(tp5.violations.some((v) => v.code === 'system_meta_leak')).toBe(true);
    expect(tp5.violations.some((v) => v.code === 'citation_hallucination')).toBe(true);

    // Strip helper leaves normal text intact
    expect(stripInlineMemoryIds('正常句子\n第二行')).toBe('正常句子\n第二行');
  });

  it('passes all 4 True Negative valid coaching replies with zero false positives', () => {
    const goodSamples = [
      '赛前两周减量的目的是把 TSB 调进 +5 ~ +15 的新鲜巅峰区来兑现比赛成绩，而不是平时涨体能的进步区。',
      '你是 1999 年出生的跑者（哪怕 1985 年生也别套用 220-年龄），明天 5 km 阈值课稳在 5:20–5:28/km。',
      '根据 Banister et al. (1975) 的脉冲响应模型与 Bosquet et al. (2007) 的减量荟萃分析，赛前减量可保持强度降低跑量。',
    ];
    for (const s of goodSamples) {
      const res = verifyCoachOutput({ text: s, diagnostics: coldDiag, locale: 'zh-CN' });
      expect(res.needsSilentRewrite, `Should not flag: ${s}`).toBe(false);
    }

    const matureGood = verifyCoachOutput({
      text: '近期连续堆量后 ACWR 已超标到 1.60，建议本周主动减量恢复。',
      diagnostics: matureHighDiag,
      locale: 'zh-CN',
    });
    expect(matureGood.needsSilentRewrite).toBe(false);
  });
});

describe('Memory Firewall, syncMerge Compatibility & Silent Rewrite Flow', () => {
  it('blocks universal science formulas while allowing personal athlete metrics & keeps syncMerge lossless', () => {
    expect(inspectMemoryWriteEntry({ category: 'insight', content: '我知道 TSB = CTL - ATL，CTL 是 42 天均值' }).allowed).toBe(false);
    expect(inspectMemoryWriteEntry({ category: 'insight', content: 'ACWR 0.8-1.3 为安全甜点区' }).allowed).toBe(false);
    expect(inspectMemoryWriteEntry({ category: 'data_summary', content: '实测静息心率 62 / 最大心率 202' }).allowed).toBe(true);
    expect(inspectMemoryWriteEntry({ category: 'lifestyle', content: '周五晚固定打篮球 2 小时' }).allowed).toBe(true);

    const batch = filterMemoryUpsertBatch([
      { category: 'insight', content: 'Banister 模型中 TSB = prevCTL - prevATL' },
      { category: 'lifestyle', content: '周五打篮球' },
      { category: 'data_summary', content: '当前 VDOT 45，实测静息心率 58' },
    ]);
    expect(batch.accepted).toHaveLength(2);
    expect(batch.rejected).toHaveLength(1);

    const dirtyMemory = {
      updatedAt: '2026-12-30T00:00:00.000Z',
      entries: [
        { id: 'mem-1', category: 'insight' as const, content: 'TSB = prevCTL - prevATL', source: 'ai' as const, updatedAt: '2026-12-30T00:00:00.000Z' },
        { id: 'mem-2', category: 'lifestyle' as const, content: '周五打篮球', source: 'ai' as const, updatedAt: '2026-12-30T00:00:00.000Z' },
      ],
    };
    const sanitized = sanitizeCoachMemoryForPrompt(dirtyMemory)!;
    expect(sanitized.entries).toHaveLength(1);
    expect(sanitized.entries[0]?.content).toBe('周五打篮球');

    // syncMerge stays completely lossless
    const baseState = {
      profile: makeProfile({ coachMemory: dirtyMemory }),
      plans: [],
      activities: [],
      prs: [],
      shoes: [],
      dailyFitness: [],
      aiProviders: [],
      proposals: [],
    };
    const { merged } = mergeSyncSnapshots(baseState, baseState);
    expect(merged.profile.coachMemory?.entries).toHaveLength(2);

    // System prompt hides memory IDs and filters polluted entries
    const ctx: AthleteContextSnapshot = {
      profile: merged.profile,
      paceZones: {
        vdot: 42,
        thresholdPaceSecPerKm: 295,
        zones: { RECOVERY: [390, 420], E: [345, 385], M: [315, 325], T: [290, 300], I: [268, 275], R: [248, 256] },
      },
      allTimePrs: {},
      recentActivitiesSummary: [],
    };
    const sysPrompt = buildCoachChatSystemPrompt(ctx, null, 'zh-CN', { coachMemory: merged.profile.coachMemory });
    expect(sysPrompt).toContain('周五打篮球');
    expect(sysPrompt).not.toContain('mem-2');
    expect(sysPrompt).not.toContain('TSB = prevCTL - prevATL');
  });

  it('executes single silent rewrite, propagates AbortError, and gracefully falls back on rewrite error', async () => {
    const coldDiag = diagnosePmcState({
      activities: [makeRun('r1', '2026-12-20', 6000, 2200, { computedTrimp: 50 })],
      dailyFitness: [{ date: '2026-12-30', totalDistanceMeters: 0, dailyLoad: 0, ctl: 13.8, atl: 24.4, tsb: -14.0 }],
      referenceDateIso: '2026-12-30',
    });

    // Successful 1-shot silent rewrite
    const mockRewrite = vi.fn(async () => '当前处于冷启动期，TSB -14.0 属于正常积累区（-20 ~ -5），无需因 ACWR 砍跑量。');
    const okRes = await runCoachOutputGuardWithSilentRewrite({
      draftText: '来自我的固化知识，ACWR 1.77 远超安全带，而且 +5~+15 是最佳进步区 (mem-1798621473029-0)。',
      userMessage: '帮我看看疲劳度',
      diagnostics: coldDiag,
      locale: 'zh-CN',
      callRewriteLlm: mockRewrite,
    });
    expect(mockRewrite).toHaveBeenCalledTimes(1);
    expect(okRes.rewritten).toBe(true);
    expect(okRes.finalText).not.toContain('固化知识');
    expect(okRes.finalText).not.toContain('mem-1798621473029-0');
    expect(okRes.rewriteVerification?.needsSilentRewrite).toBe(false);

    // AbortSignal propagation
    const ac = new AbortController();
    ac.abort();
    await expect(
      runCoachOutputGuardWithSilentRewrite({
        draftText: 'Banister (1985) 建议砍量。',
        userMessage: '依据是什么？',
        diagnostics: coldDiag,
        locale: 'zh-CN',
        signal: ac.signal,
        callRewriteLlm: mockRewrite,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // Network/LLM error fallback returns sanitized draft without losing message
    const fbRes = await runCoachOutputGuardWithSilentRewrite({
      draftText: 'Ted Simola 建议本周注意休息 (mem-999999-0)。',
      userMessage: '有什么建议？',
      diagnostics: coldDiag,
      locale: 'zh-CN',
      callRewriteLlm: async () => {
        throw new Error('local LLM timeout');
      },
    });
    expect(fbRes.usedFallback).toBe(true);
    expect(fbRes.finalText).not.toContain('mem-999999-0');
    expect(fbRes.finalText).toContain('Ted Simola');
  });
});

describe('Stage 1: positive-direction TSB inversion & local date anchor', () => {
  const diag = diagnosePmcState({
    activities: [makeRun('s1', '2026-12-16', 6000, 2200, { computedTrimp: 50 })],
    dailyFitness: [{ date: '2026-12-30', totalDistanceMeters: 0, dailyLoad: 0, ctl: 13.8, atl: 24.4, tsb: -14.0 }],
    referenceDateIso: '2026-12-30',
  });

  it('flags "正向的涨体能区间" / "正向进步区" while keeping negated phrasing clean', () => {
    for (const bad of ['TSB 在正向的涨体能区间', '目前 TSB 处于正向进步区，可以继续加量。']) {
      const res = verifyCoachOutput({ text: bad, diagnostics: diag, locale: 'zh-CN' });
      expect(res.needsSilentRewrite, `Should flag: ${bad}`).toBe(true);
      expect(res.violations.some((v) => v.code === 'tsb_sign_inversion')).toBe(true);
    }
    for (const good of [
      '把 TSB 调进正值巅峰区，而不是正向涨体能区间',
      '赛前两周减量的目的是把 TSB 调进 +5 ~ +15 的新鲜巅峰区来兑现比赛成绩，而不是平时涨体能的进步区。',
      'TSB +8 属于赛前新鲜区，非日常涨体能区。',
    ]) {
      const res = verifyCoachOutput({ text: good, diagnostics: diag, locale: 'zh-CN' });
      expect(res.needsSilentRewrite, `Should not flag: ${good}`).toBe(false);
    }
  });

  const ctx: AthleteContextSnapshot = {
    profile: makeProfile(),
    paceZones: {
      vdot: 42,
      thresholdPaceSecPerKm: 295,
      zones: { RECOVERY: [390, 420], E: [345, 385], M: [315, 325], T: [290, 300], I: [268, 275], R: [248, 256] },
    },
    allTimePrs: {},
    recentActivitiesSummary: [
      { date: '2026-12-31', title: '轻松跑', distanceMeters: 6870, avgPaceSecPerKm: 360 },
      { date: '2026-12-29', title: '间歇', distanceMeters: 9000, avgPaceSecPerKm: 300 },
    ],
  };
  const plan: ActivePlanSummary = {
    planId: 'plan-1',
    title: '半马 16 周',
    currentWeekNumber: 1,
    weeks: [
      {
        weekNumber: 1,
        workouts: [
          { id: 'w3', date: '2026-12-30', dayOfWeek: 3, type: 'rest', title: '休息', status: 'completed' },
          { id: 'w4', date: '2026-12-31', dayOfWeek: 4, type: 'easy', title: '轻松跑 8K', status: 'completed', estimatedDistanceMeters: 8000 },
          { id: 'w5', date: '2027-01-01', dayOfWeek: 5, type: 'tempo', title: '节奏跑', status: 'planned', estimatedDistanceMeters: 10000 },
        ],
      },
    ],
  };

  it('injects the local-date / active-plan-slot anchor and strict no-future-date rule before Athlete Profile', () => {
    const prompt = buildCoachChatSystemPrompt(ctx, plan, 'zh-CN', { referenceDate: '2026-12-31' });
    const anchor =
      "Today's Local Date: 2026-12-31 (Thursday) -> Active Plan Slot: D4 (status: completed, logged 6.87 km vs planned 8.00 km)";
    expect(prompt).toContain(anchor);
    expect(prompt).toContain(
      '严禁询问未来日期（date > today）的课表是否已在今天执行或被打断；若今日对应课表已处于 completed，直接基于已录入的实跑数据复盘，无需再次索要录入。',
    );
    expect(prompt.indexOf(anchor)).toBeLessThan(prompt.indexOf('## Athlete Profile'));
  });

  it('handles pending, rest/unscheduled, and no-plan anchors', () => {
    const pending = buildTodayPlanAnchorLine(ctx, plan, '2027-01-01');
    expect(pending).toBe(
      "Today's Local Date: 2027-01-01 (Friday) -> Active Plan Slot: D5 (status: planned, not yet logged, planned 10.00 km)",
    );
    expect(buildTodayPlanAnchorLine(ctx, plan, '2026-12-30')).toBe(
      "Today's Local Date: 2026-12-30 (Wednesday) -> Active Plan Slot: D3 (status: completed, rest day)",
    );
    expect(buildTodayPlanAnchorLine(ctx, plan, '2027-01-05')).toContain('Active Plan Slot: none');
    expect(buildTodayPlanAnchorLine(ctx, null, '2026-12-31')).toBe(
      "Today's Local Date: 2026-12-31 (Thursday) -> No active training plan (logged 6.87 km today)",
    );
    // Without a reference date, falls back to device-local (not UTC) today
    const now = new Date();
    const localYmd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    expect(buildTodayPlanAnchorLine(ctx, null)).toContain(`Today's Local Date: ${localYmd}`);
  });
});

describe('Stage 1 review regressions (Astra #184)', () => {
  const diag = diagnosePmcState({
    activities: [makeRun('r1', '2026-12-16', 6000, 2200, { computedTrimp: 50 })],
    dailyFitness: [{ date: '2026-12-30', totalDistanceMeters: 0, dailyLoad: 0, ctl: 13.8, atl: 24.4, tsb: -14.0 }],
    referenceDateIso: '2026-12-30',
  });
  const verify = (text: string) => verifyCoachOutput({ text, diagnostics: diag, locale: 'zh-CN' });

  it('positive-direction detector requires TSB context and honours negation between 正向 and the claim', () => {
    expect(verify('TSB 正向并不等于涨体能区').needsSilentRewrite).toBe(false);
    expect(verify('TSB 正向不代表涨体能').needsSilentRewrite).toBe(false);
    expect(verify('TSB 正向并不意味着涨体能').needsSilentRewrite).toBe(false);
    expect(verify('TSB 为负时正向反馈能帮助涨体能').needsSilentRewrite).toBe(false);
    expect(verify('正向反馈帮助你涨体能').needsSilentRewrite).toBe(false);
    expect(verify('TSB 在正向的涨体能区间').needsSilentRewrite).toBe(true);
  });

  it('checks every wrong-zone claim and resets negation at contrast markers', () => {
    const r = verify('TSB +8 不是最佳训练区却是最佳进步区');
    expect(r.needsSilentRewrite).toBe(true);
    expect(r.violations.some((v) => v.code === 'tsb_sign_inversion')).toBe(true);
    expect(verify('TSB +8 不是最佳训练区反倒是最佳进步区').needsSilentRewrite).toBe(true);
    expect(verify('TSB +8 不是最佳训练区反而是最佳进步区').needsSilentRewrite).toBe(true);
    expect(verify('TSB +8 不是最佳训练区，而是最佳进步区').needsSilentRewrite).toBe(true);
    expect(verify('TSB +8 不是最佳训练区，也不是最佳进步区').needsSilentRewrite).toBe(false);
  });

  it('非常规 does not mask an affirmative claim, while 非日常涨体能区 stays a true negative', () => {
    expect(verify('TSB +8 非常规训练时是最佳进步区').needsSilentRewrite).toBe(true);
    expect(verify('TSB +8 属于赛前新鲜区，非日常涨体能区。').needsSilentRewrite).toBe(false);
  });

  const baseCtx = (recent: AthleteContextSnapshot['recentActivitiesSummary']): AthleteContextSnapshot => ({
    profile: makeProfile(),
    paceZones: {
      vdot: 42,
      thresholdPaceSecPerKm: 295,
      zones: { RECOVERY: [390, 420], E: [345, 385], M: [315, 325], T: [290, 300], I: [268, 275], R: [248, 256] },
    },
    allTimePrs: {},
    recentActivitiesSummary: recent,
  });
  const plan: ActivePlanSummary = {
    planId: 'plan-1',
    title: '半马',
    weeks: [
      {
        weekNumber: 1,
        workouts: [
          { id: 'w4', date: '2026-12-31', dayOfWeek: 4, type: 'easy', title: '轻松跑 8K', status: 'completed', estimatedDistanceMeters: 8000 },
        ],
      },
    ],
  };

  it('buckets UTC ISO activity timestamps into the local day (07:30 UTC+8 = 23:30Z previous day)', () => {
    const ctx = baseCtx([
      { date: '2026-12-30T23:30:00.000Z', title: '晨跑', distanceMeters: 6870, avgPaceSecPerKm: 360 },
      { date: '2026-12-30T10:00:00.000Z', title: '昨天', distanceMeters: 5000, avgPaceSecPerKm: 360 },
    ]);
    expect(buildTodayPlanAnchorLine(ctx, plan, '2026-12-31', 480)).toBe(
      "Today's Local Date: 2026-12-31 (Thursday) -> Active Plan Slot: D4 (status: completed, logged 6.87 km vs planned 8.00 km)",
    );
    const prompt = buildCoachChatSystemPrompt(ctx, plan, 'zh-CN', { referenceDate: '2026-12-31', tzOffsetMinutes: 480 });
    expect(prompt).toContain('logged 6.87 km vs planned 8.00 km');
  });

  it('never emits "not yet logged" for a completed slot without a matching activity', () => {
    const line = buildTodayPlanAnchorLine(baseCtx([]), plan, '2026-12-31', 480);
    expect(line).not.toContain('not yet logged');
    expect(line).toBe(
      "Today's Local Date: 2026-12-31 (Thursday) -> Active Plan Slot: D4 (status: completed, planned 8.00 km; logged run not in recent summary)",
    );
  });
});
