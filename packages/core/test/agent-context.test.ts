import { describe, expect, it } from 'vitest';
import {
  buildCoachChatSystemPrompt,
  buildContextBudgetReport,
  buildFullAthleteDigest,
  compactChatHistoryDeterministically,
  estimateTokenCount,
  extractPromptToolCalls,
  formatFullDigestForPrompt,
  formatToolsForAnthropic,
  formatToolsForGemini,
  formatToolsForOpenAi,
  mergeSyncSnapshots,
  OPENRUNNER_AGENT_TOOLS,
  selectContextWindow,
  stripToolCallMarkup,
  type ActivityRecord,
  type AthleteContextSnapshot,
  type AthleteProfile,
  type DailyFitnessMetric,
  type PersonalRecord,
  type ShoeRecord,
} from '../src';

function makeProfile(overrides: Partial<AthleteProfile> = {}): AthleteProfile {
  return {
    id: 'ath-1',
    displayName: '林风',
    unitSystem: 'metric',
    locale: 'zh-CN',
    fitnessVdot: 46,
    thresholdPaceSecPerKm: 274,
    maxHr: 190,
    restingHr: 52,
    allowOsAiDirectWrite: false,
    updatedAt: '2026-12-30T00:00:00.000Z',
    ...overrides,
  };
}

describe('buildFullAthleteDigest & formatFullDigestForPrompt', () => {
  it('aggregates multi-month runs, zone mix, PR progression, realistic forecast, and data quality alerts', () => {
    const profile = makeProfile();
    const shoes: ShoeRecord[] = [
      {
        id: 's1',
        name: 'Novablast 4',
        initialDistanceMeters: 520000,
        loggedDistanceMeters: 40000,
        maxDistanceMeters: 600000,
        defaultForTypes: ['easy'],
        isRetired: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const activities: ActivityRecord[] = [
      {
        id: 'a1',
        source: 'tcx_import',
        title: 'Easy 6K',
        startedAt: '2026-10-15T07:00:00.000Z',
        endedAt: '2026-10-15T07:36:00.000Z',
        elapsedSec: 2160,
        movingSec: 2160,
        distanceMeters: 6000,
        avgPaceSecPerKm: 360,
        elevationGainMeters: 20,
        elevationLossMeters: 20,
        laps: [],
      },
      {
        id: 'a2',
        source: 'phone_gps',
        shoeId: 's1',
        title: 'Tempo 10K',
        startedAt: '2026-12-20T07:00:00.000Z',
        endedAt: '2026-12-20T07:48:00.000Z',
        elapsedSec: 2880,
        movingSec: 2880,
        distanceMeters: 10000,
        avgPaceSecPerKm: 288,
        avgHr: 168,
        computedRtss: 74,
        elevationGainMeters: 30,
        elevationLossMeters: 30,
        laps: [],
      },
      {
        id: 'a3',
        source: 'phone_gps',
        shoeId: 's1',
        title: 'LSD 14K',
        startedAt: '2026-12-27T07:00:00.000Z',
        endedAt: '2026-12-27T08:19:20.000Z',
        elapsedSec: 4760,
        movingSec: 4760,
        distanceMeters: 14000,
        avgPaceSecPerKm: 340,
        avgHr: 150,
        computedTrimp: 96,
        elevationGainMeters: 50,
        elevationLossMeters: 50,
        laps: [],
      },
    ];
    const prs: PersonalRecord[] = [
      {
        id: 'pr1',
        distanceCategory: '5K',
        distanceMeters: 5000,
        durationSec: 1500,
        avgPaceSecPerKm: 300,
        estimatedVdot: 38.2,
        achievedAt: '2026-06-01T00:00:00.000Z',
        source: 'manual_race',
        isAllTimeBest: false,
      },
      {
        id: 'pr2',
        distanceCategory: '5K',
        distanceMeters: 5000,
        durationSec: 1420,
        avgPaceSecPerKm: 284,
        estimatedVdot: 40.8,
        achievedAt: '2026-11-10T00:00:00.000Z',
        source: 'manual_race',
        isAllTimeBest: true,
      },
    ];
    const dailyFitness: DailyFitnessMetric[] = [
      { date: '2026-12-29', totalDistanceMeters: 0, dailyLoad: 0, ctl: 12.4, atl: 21.8, tsb: -9.4 },
    ];

    const digest = buildFullAthleteDigest({
      profile,
      prs,
      activities,
      dailyFitness,
      shoes,
      referenceDateIso: '2026-12-30',
    });

    expect(digest.totalActivities).toBe(3);
    expect(digest.totalDistanceKm).toBe(30);
    expect(digest.firstRunDate).toBe('2026-10-15');
    expect(digest.lastRunDate).toBe('2026-12-27');
    expect(digest.weeklyVolumeTrend).toHaveLength(8);
    expect(digest.monthlyVolumeTrend).toHaveLength(6);
    expect(digest.consistency.longestRunKmAllTime).toBe(14);
    expect(digest.prProgression['5K'].map((p) => p.id)).toEqual(['pr1', 'pr2']);

    const alertCodes = digest.dataQualityAlerts.map((a) => a.code);
    expect(alertCodes).toContain('missing_hr_runs');
    expect(alertCodes).toContain('unassigned_shoe_runs');
    expect(alertCodes).toContain('stale_fitness_metrics');
    expect(alertCodes).toContain('shoe_near_retire');
    expect(alertCodes).toContain('vdot_drift');

    const promptText = formatFullDigestForPrompt(digest, 'metric');
    expect(promptText).toContain('All-Time Totals: 3 runs, 30.0 km');
    expect(promptText).toContain('Realistic Calibrated Fitness');
    expect(promptText).toContain('Predicted Finish Times: 5K');
  });
});

describe('Context Manager (token estimation & rolling compaction)', () => {
  it('estimates bilingual tokens and compacts older messages while keeping recent turns', () => {
    expect(estimateTokenCount('hello world')).toBeGreaterThan(0);
    expect(estimateTokenCount('今天跑步十公里')).toBeGreaterThan(estimateTokenCount('hello'));

    const messages = Array.from({ length: 14 }, (_, idx) => ({
      id: `m-${idx}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      text: `第 ${idx + 1} 轮对话：配速 6:15/km，心率 148 bpm，距离 8 km`,
      createdAt: `2026-12-${String(idx + 10).padStart(2, '0')}T07:00:00.000Z`,
      toolSummaries: idx === 3 ? ['recalculate_metrics: ok'] : undefined,
    }));

    const windowSel = selectContextWindow({ messages, keepRecentCount: 6, tokenTrigger: 3600 });
    expect(windowSel.shouldCompact).toBe(true);
    expect(windowSel.toCompact).toHaveLength(8);
    expect(windowSel.recentMessages).toHaveLength(6);

    const summary = compactChatHistoryDeterministically(windowSel.toCompact);
    expect(summary).toContain('第 1 轮对话');
    expect(summary).toContain('recalculate_metrics: ok');

    const budget = buildContextBudgetReport({
      systemText: 'SYSTEM PROMPT',
      memoryText: 'GOAL: Sub 2:00 HM',
      summaryText: summary,
      messages,
      summarizedCount: windowSel.nextSummarizedCount,
    });
    expect(budget.summarizedMessages).toBe(8);
    expect(budget.activeRecentMessages).toBe(6);
    expect(budget.totalTokens).toBeGreaterThan(0);
  });
});

describe('Agent Tools & Prompt Fallback Parsing', () => {
  it('exposes all 21 tools and formats cleanly for OpenAI, Anthropic, and Gemini', () => {
    expect(OPENRUNNER_AGENT_TOOLS).toHaveLength(21);
    expect(formatToolsForOpenAi()).toHaveLength(21);
    expect(formatToolsForAnthropic()).toHaveLength(21);
    expect(formatToolsForGemini()[0]?.functionDeclarations).toHaveLength(21);
  });

  it('extracts XML and fenced tool_call blocks and strips markup from visible prose', () => {
    const raw = [
      '我先读取全部数据再帮你重算：',
      '<tool_call>{"name":"get_full_athlete_digest","arguments":{}}</tool_call>',
      '```tool_call',
      '{"name":"recalculate_metrics","arguments":{"forceActivityLoad":true,"rescanPrs":true,}}',
      '```',
      '<tool_call>{broken json</tool_call>',
      '请稍等。',
    ].join('\n');

    const calls = extractPromptToolCalls(raw);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.name).toBe('get_full_athlete_digest');
    expect(calls[1]?.name).toBe('recalculate_metrics');
    expect(calls[1]?.arguments).toEqual({ forceActivityLoad: true, rescanPrs: true });

    const visible = stripToolCallMarkup(raw);
    expect(visible).not.toContain('<tool_call>');
    expect(visible).not.toContain('```tool_call');
    expect(visible).toContain('我先读取全部数据再帮你重算：');
    expect(visible).toContain('请稍等。');
  });
});

describe('Sync merge & System Prompt with Coach Memory', () => {
  it('merges Coach Memory losslessly across devices and renders extras in system prompt', () => {
    const localState = {
      profile: makeProfile({
        updatedAt: '2026-12-29T10:00:00.000Z',
        coachMemory: {
          runnerSummary: '旧摘要',
          updatedAt: '2026-12-29T10:00:00.000Z',
          entries: [
            {
              id: 'mem-1',
              category: 'injury' as const,
              content: '左小腿偶尔紧张',
              source: 'user' as const,
              updatedAt: '2026-12-29T10:00:00.000Z',
            },
          ],
        },
      }),
      plans: [],
      activities: [],
      prs: [],
      shoes: [],
      dailyFitness: [],
      aiProviders: [],
      proposals: [],
    };
    const remoteState = {
      ...localState,
      profile: makeProfile({
        updatedAt: '2026-12-30T08:00:00.000Z',
        coachMemory: {
          runnerSummary: '半马备赛中，近期恢复良好',
          lastOrganizedAt: '2026-12-30T08:00:00.000Z',
          updatedAt: '2026-12-30T08:00:00.000Z',
          entries: [
            {
              id: 'mem-1-copy',
              category: 'injury' as const,
              content: '左小腿偶尔紧张',
              source: 'ai' as const,
              updatedAt: '2026-12-30T07:00:00.000Z',
            },
            {
              id: 'mem-2',
              category: 'goal' as const,
              content: '2027 春季半马破 2:00',
              source: 'ai' as const,
              updatedAt: '2026-12-30T08:00:00.000Z',
            },
          ],
        },
      }),
    };

    const { merged } = mergeSyncSnapshots(localState, remoteState);
    expect(merged.profile.coachMemory?.runnerSummary).toBe('半马备赛中，近期恢复良好');
    expect(merged.profile.coachMemory?.entries).toHaveLength(2);

    const ctx: AthleteContextSnapshot = {
      profile: merged.profile,
      paceZones: {
        vdot: 46,
        thresholdPaceSecPerKm: 274,
        zones: {
          RECOVERY: [365, 395],
          E: [320, 355],
          M: [290, 300],
          T: [270, 278],
          I: [248, 255],
          R: [230, 238],
        },
      },
      allTimePrs: {},
      recentActivitiesSummary: [],
    };
    const prompt = buildCoachChatSystemPrompt(ctx, null, 'zh-CN', {
      fullDigestText: '- All-Time Totals: 12 runs, 98.5 km',
      coachMemory: merged.profile.coachMemory,
      sessionSummary: '- User asked to check TSB and reorganize data',
      enableAgentTools: true,
    });
    expect(prompt).toContain('## Full Training History Digest');
    expect(prompt).toContain('## Coach Memory (Long-Term Runner Dossier)');
    expect(prompt).toContain('2027 春季半马破 2:00');
    expect(prompt).toContain('## Earlier Conversation Summary');
    expect(prompt).toContain('## Autonomous Agent Capabilities');
  });
});
