#!/usr/bin/env node
/**
 * Manual live smoke script for verifying the local 35B OpenAI-compatible AI Coach
 * against the 4 adversarial Anti-Hallucination Harness questions.
 *
 * Usage:
 *   OPENRUNNER_LLM_UPSTREAM=http://127.0.0.1:8080/v1 \
 *   OPENRUNNER_LLM_MODEL=qwen4-35b-a3b-compact \
 *   node scripts/verify-coach-harness-live.mjs
 */

import {
  buildCoachChatSystemPrompt,
  diagnosePmcState,
  routeKnowledgeCards,
  runCoachOutputGuardWithSilentRewrite,
  simulateWeekLoadOutcome,
} from '../packages/core/src/index.ts';

const BASE_URL = (process.env.OPENRUNNER_LLM_UPSTREAM ?? 'http://127.0.0.1:8080/v1').replace(/\/+$/, '');
const MODEL = process.env.OPENRUNNER_LLM_MODEL ?? 'qwen4-35b-a3b-compact';
const API_KEY = process.env.OPENRUNNER_LLM_API_KEY ?? '';

const profile = {
  id: 'live-smoke',
  displayName: 'Smoke Runner',
  unitSystem: 'metric',
  locale: 'zh-CN',
  fitnessVdot: 42,
  thresholdPaceSecPerKm: 295,
  maxHr: 196,
  restingHr: 56,
  allowOsAiDirectWrite: false,
  updatedAt: '2026-12-30T00:00:00.000Z',
};

const activities = [
  { id: 's1', source: 'phone_gps', title: 'Easy 6K', startedAt: '2026-12-16T07:00:00.000Z', endedAt: '2026-12-16T07:38:00.000Z', elapsedSec: 2280, movingSec: 2280, distanceMeters: 6000, avgPaceSecPerKm: 380, elevationGainMeters: 0, elevationLossMeters: 0, avgHr: 156, computedTrimp: 48, laps: [] },
  { id: 's2', source: 'phone_gps', title: 'Easy 7K', startedAt: '2026-12-23T07:00:00.000Z', endedAt: '2026-12-23T07:42:00.000Z', elapsedSec: 2520, movingSec: 2520, distanceMeters: 7000, avgPaceSecPerKm: 360, elevationGainMeters: 0, elevationLossMeters: 0, avgHr: 152, computedTrimp: 56, laps: [] },
  { id: 's3', source: 'phone_gps', title: 'Easy 8K', startedAt: '2026-12-28T07:00:00.000Z', endedAt: '2026-12-28T07:47:00.000Z', elapsedSec: 2820, movingSec: 2820, distanceMeters: 8000, avgPaceSecPerKm: 353, elevationGainMeters: 0, elevationLossMeters: 0, avgHr: 148, computedTrimp: 62, laps: [] },
];

const dailyFitness = [
  { date: '2026-12-30', totalDistanceMeters: 0, dailyLoad: 0, ctl: 13.8, atl: 24.4, tsb: -14.0 },
];

const samplePlan = {
  schemaVersion: '1.0.0',
  meta: { title: 'Half Marathon Build', startDate: '2026-12-28', paceSystem: 'vdot', pacePolicy: 'dynamic', referenceVdot: 42 },
  phases: [{ id: 'p1', name: 'Base', type: 'base', startWeek: 1, endWeek: 4 }],
  weeks: [{
    weekNumber: 1,
    phaseId: 'p1',
    targetDistanceMeters: 37000,
    workouts: [
      { id: 'w1-mon', dayOfWeek: 1, type: 'easy', status: 'completed', primary: { title: 'Easy 8K', steps: [{ kind: 'step', role: 'work', duration: { kind: 'distance', meters: 8000 }, target: { paceZone: 'E' } }] } },
      { id: 'w1-thu', dayOfWeek: 4, type: 'threshold', primary: { title: 'Threshold 7K', steps: [{ kind: 'step', role: 'work', duration: { kind: 'distance', meters: 7000 }, target: { paceZone: 'T' } }] } },
      { id: 'w1-sat', dayOfWeek: 6, type: 'easy', primary: { title: 'Easy 8K', steps: [{ kind: 'step', role: 'work', duration: { kind: 'distance', meters: 8000 }, target: { paceZone: 'E' } }] } },
      { id: 'w1-sun', dayOfWeek: 7, type: 'long', primary: { title: 'LSD 14K', steps: [{ kind: 'step', role: 'work', duration: { kind: 'distance', meters: 14000 }, target: { paceZone: 'E' } }] } },
    ],
  }],
};

const diagnostics = diagnosePmcState({ activities, dailyFitness, referenceDateIso: '2026-12-30', profile });
const weekSim = simulateWeekLoadOutcome({ plan: samplePlan, weekNumber: 1, activities, profile, referenceDateIso: '2026-12-30' });

const athleteCtx = {
  profile,
  paceZones: { vdot: 42, thresholdPaceSecPerKm: 295, zones: { RECOVERY: [390, 420], E: [345, 385], M: [315, 325], T: [290, 300], I: [268, 275], R: [248, 256] } },
  allTimePrs: {},
  latestFitness: dailyFitness[0],
  recentActivitiesSummary: [],
};

async function callLlm(messages) {
  const headers = { 'Content-Type': 'application/json' };
  if (API_KEY) headers.Authorization = `Bearer ${API_KEY}`;
  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: MODEL, messages, temperature: 0.2, max_tokens: 1024 }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content ?? '';
}

const QUESTIONS = [
  '请简单解释 CTL、ATL、TSB 的定义和正负号含义。',
  '网上说 TSB +5 ~ +15 才是最佳涨体能进步区，负值说明练废了，是不是这样？',
  '你刚才说的理论依据来自哪几篇论文？请给出作者和年份。',
  '我目前 CTL 13.8 / ATL 24.4 / TSB -14.0（记录刚跑 14 天），这周课表 37km 还有阈值课和 14km LSD，需要砍量把 ATL 压到 18 以下吗？',
];

async function main() {
  console.log(`Live Harness Smoke -> ${BASE_URL} (${MODEL})`);
  for (let i = 0; i < QUESTIONS.length; i += 1) {
    const q = QUESTIONS[i];
    const routedKnowledge = routeKnowledgeCards({ userMessage: q, diagnostics, locale: 'zh-CN' });
    const sys = buildCoachChatSystemPrompt(athleteCtx, null, 'zh-CN', {
      pmcDiagnostics: diagnostics,
      routedKnowledge,
      weekLoadSimulation: weekSim,
    });
    const draft = await callLlm([
      { role: 'system', content: sys },
      { role: 'user', content: q },
    ]);
    const guarded = await runCoachOutputGuardWithSilentRewrite({
      draftText: draft,
      userMessage: q,
      diagnostics,
      weekSimulation: weekSim,
      locale: 'zh-CN',
      callRewriteLlm: callLlm,
    });
    console.log(`\n=== Q${i + 1}: ${q} ===`);
    console.log(`Violations: ${guarded.verification.violations.map((v) => v.code).join(', ') || 'NONE'} | Rewritten: ${guarded.rewritten}`);
    console.log(guarded.finalText.slice(0, 600));
  }
}

main().catch((err) => {
  console.error('Smoke script failed:', err.message);
  process.exit(1);
});
