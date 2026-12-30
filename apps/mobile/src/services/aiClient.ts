import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  buildPromptToolsInstructions,
  extractPromptToolCalls,
  formatToolsForAnthropic,
  formatToolsForGemini,
  formatToolsForOpenAi,
  stripLlmThinkingTags,
  stripToolCallMarkup,
  type AgentToolCall,
  type AgentToolDefinition,
  type AiProviderConfig,
  type Locale,
  type OpenRunnerPatchV1,
  type OpenRunnerPlanV1,
} from '@openrunner/core';
import { addDaysIso, formatIsoDate } from '../db/seedData';
import { getSyncConfig } from './syncClient';

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: AgentToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface AiCompletionOptions {
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  tools?: readonly AgentToolDefinition[];
  preferPromptTools?: boolean;
  forceMock?: boolean;
  allowReasoningFallback?: boolean;
  /** Internal flag used to retry once without `response_format` after structured output errors. */
  disableResponseFormat?: boolean;
  activePlanId?: string;
  activePlan?: OpenRunnerPlanV1;
  locale?: Locale;
}

export interface AiCompletionResult {
  content: string;
  model: string;
  providerName: string;
  isMock: boolean;
  latencyMs: number;
  toolCalls?: AgentToolCall[];
  usedFallbackToolPrompt?: boolean;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  isMock?: boolean;
}

export interface AiProviderPreset {
  id: string;
  label: string;
  providerType: AiProviderConfig['providerType'];
  baseUrl: string;
  modelId: string;
  requiresApiKey: boolean;
  notes: string;
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'preset-openai',
    label: 'OpenAI (GPT-4o mini)',
    providerType: 'openai_compat',
    baseUrl: 'https://api.openai.com/v1',
    modelId: 'gpt-4o-mini',
    requiresApiKey: true,
    notes: 'Fast structured JSON output with native JSON mode.',
  },
  {
    id: 'preset-anthropic',
    label: 'Anthropic (Claude 3.5 Sonnet)',
    providerType: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    modelId: 'claude-3-5-sonnet-latest',
    requiresApiKey: true,
    notes: 'Strong periodization reasoning and coaching explanations.',
  },
  {
    id: 'preset-gemini',
    label: 'Google Gemini (4 Helium)',
    providerType: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    modelId: 'gemini-4-helium',
    requiresApiKey: true,
    notes: 'Native responseMimeType JSON output with strong periodization reasoning.',
  },
  {
    id: 'preset-gemini-flash',
    label: 'Google Gemini (3 Flash)',
    providerType: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    modelId: 'gemini-3-flash-preview',
    requiresApiKey: true,
    notes: 'Ultra-fast structured JSON output with low latency.',
  },
  {
    id: 'preset-ollama',
    label: 'Local Ollama (LAN)',
    providerType: 'openai_compat',
    baseUrl: 'http://192.168.1.50:11434/v1',
    modelId: 'qwen2.5:14b',
    requiresApiKey: false,
    notes: '100% private LAN local LLM via OpenAI-compatible endpoint.',
  },
  {
    id: 'preset-lmstudio',
    label: 'LM Studio (LAN)',
    providerType: 'openai_compat',
    baseUrl: 'http://192.168.1.50:1234/v1',
    modelId: 'local-model',
    requiresApiKey: false,
    notes: 'Local desktop inference over private Wi-Fi.',
  },
  {
    id: 'preset-custom-agent',
    label: 'Custom Agent (Dify / n8n / OpenRouter)',
    providerType: 'openai_compat',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelId: 'anthropic/claude-3.5-sonnet',
    requiresApiKey: true,
    notes: 'Works with any OpenAI-compatible gateway or agent workflow.',
  },
];

// ============================================================================
// Secure API Key Storage (expo-secure-store on Native + Web safe fallback)
// ============================================================================

const WEB_KEY_PREFIX = 'openrunner_sec_key_';
const memoryKeyStore = new Map<string, string>();

function buildSecureKeyAlias(providerId: string): string {
  const safeId = providerId.replace(/[^A-Za-z0-9._-]/g, '_');
  return `openrunner.ai_key.${safeId}`;
}

export async function saveProviderApiKey(providerId: string, apiKey: string): Promise<string> {
  const alias = buildSecureKeyAlias(providerId);
  const trimmed = apiKey.trim();

  if (!trimmed) {
    await deleteProviderApiKey(providerId);
    return alias;
  }

  memoryKeyStore.set(alias, trimmed);

  if (Platform.OS === 'web') {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        globalThis.localStorage.setItem(`${WEB_KEY_PREFIX}${alias}`, trimmed);
      } catch {
        // Fallback to memory store
      }
    }
    return alias;
  }

  try {
    await SecureStore.setItemAsync(alias, trimmed, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  } catch {
    // Fallback to memory store on unsupported simulator configurations
  }
  return alias;
}

export async function getProviderApiKey(providerId: string): Promise<string | null> {
  const alias = buildSecureKeyAlias(providerId);
  const cached = memoryKeyStore.get(alias);
  if (cached) return cached;

  if (Platform.OS === 'web') {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        const stored = globalThis.localStorage.getItem(`${WEB_KEY_PREFIX}${alias}`);
        if (stored) {
          memoryKeyStore.set(alias, stored);
          return stored;
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  try {
    const stored = await SecureStore.getItemAsync(alias);
    if (stored) {
      memoryKeyStore.set(alias, stored);
    }
    return stored;
  } catch {
    return null;
  }
}

export async function deleteProviderApiKey(providerId: string): Promise<void> {
  const alias = buildSecureKeyAlias(providerId);
  memoryKeyStore.delete(alias);

  if (Platform.OS === 'web') {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        globalThis.localStorage.removeItem(`${WEB_KEY_PREFIX}${alias}`);
      } catch {
        // Ignore
      }
    }
    return;
  }

  try {
    await SecureStore.deleteItemAsync(alias);
  } catch {
    // Ignore
  }
}

export async function hasProviderApiKey(providerId: string): Promise<boolean> {
  const key = await getProviderApiKey(providerId);
  return Boolean(key && key.trim().length > 0);
}

export function isLocalNetworkUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.lan') ||
      host.endsWith('.home.arpa') ||
      host.endsWith('.ts.net')
    ) {
      return true;
    }
    if (/^10\.\d+\.\d+\.\d+$/.test(host)) return true;
    if (/^192\.168\.\d+\.\d+$/.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host)) return true;
    // Tailscale / RFC 6598 CGNAT private range (100.64.0.0/10 -> 100.64.0.0 – 100.127.255.255)
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

async function getHomelabSyncBearerToken(targetUrl: string): Promise<string | null> {
  if (!isLocalNetworkUrl(targetUrl)) return null;
  try {
    const syncCfg = await getSyncConfig();
    const token = syncCfg.token?.trim();
    if (!token || !syncCfg.serverUrl?.trim()) return null;
    if (new URL(targetUrl).origin !== new URL(syncCfg.serverUrl).origin) {
      return null;
    }
    return token;
  } catch {
    return null;
  }
}

// ============================================================================
// Offline Mock Coach Generator (Zero-Key Interactive Demo Mode)
// ============================================================================

function containsChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

function getNextMondayIso(): string {
  const now = new Date();
  const jsDay = now.getDay();
  const offset = jsDay === 0 ? 1 : 8 - jsDay;
  const nextMon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12, 0, 0);
  return formatIsoDate(nextMon);
}

function buildMockMacroBlueprint(promptText: string, isZh: boolean): string {
  const is5k = /(?:^|[^0-9])5\s*(?:k|公里)/i.test(promptText);
  const is10k = /(?:^|[^0-9])10\s*(?:k|公里)/i.test(promptText);
  const isHm = /half\s*marathon|半马|半程马拉松|\bhm\b/i.test(promptText);
  const isFm = /full\s*marathon|全马|全程马拉松|\bfm\b|(?<!half\s)\bmarathon\b/i.test(promptText);
  const startDate = getNextMondayIso();
  const raceDate = addDaysIso(startDate, 27);
  const goalDist = is5k ? 5000 : is10k ? 10000 : isFm ? 42195 : isHm ? 21097.5 : undefined;
  const goalTime = is5k ? 1170 : is10k ? 2430 : isFm ? 11880 : isHm ? 5610 : undefined;
  const title = is5k
    ? isZh
      ? '4周 5公里速度强化计划'
      : '4-Week 5K Speed & VO2max Plan'
    : is10k
      ? isZh
        ? '4周 10公里阈值强化计划'
        : '4-Week 10K Threshold Plan'
      : isFm
        ? isZh
          ? '4周全程马拉松周期强化计划'
          : '4-Week Marathon Build Plan'
        : isHm
          ? isZh
            ? '4周半程马拉松周期强化计划'
            : '4-Week Half Marathon Build Plan'
          : isZh
            ? '4周个性化训练计划'
            : '4-Week Personalized Running Plan';
  const goalRace =
    goalDist !== undefined
      ? {
          name: is5k
            ? isZh
              ? '5公里目标'
              : '5K Goal'
            : is10k
              ? isZh
                ? '10公里目标'
                : '10K Goal'
              : isFm
                ? isZh
                  ? '全程马拉松目标'
                  : 'Marathon Goal'
                : isZh
                  ? '半程马拉松目标'
                  : 'Half Marathon Goal',
          date: raceDate,
          distanceMeters: goalDist,
          targetTimeSec: goalTime,
        }
      : undefined;

  const blueprint = {
    schemaVersion: '1.0.0' as const,
    meta: {
      title,
      description: isZh
        ? '基于 VDOT 49.5 锚点设计的 4 周周期化蓝图：1周有氧巩固 + 2周阈值与间歇强化 + 1周减量调整周，所有强度课附带 Plan B 防疲劳备选方案。'
        : '4-week periodized blueprint anchored at VDOT 49.5: 1-week Base consolidation, 2-week Threshold/VO2max progression, and 1-week Taper with Plan B fatigue shields.',
      author: 'openRunner AI Coach (Offline Mock)',
      startDate,
      ...(goalRace ? { goalRace } : {}),
      paceSystem: 'vdot' as const,
      pacePolicy: 'dynamic' as const,
      referenceVdot: 49.5,
      tags: ['ai-generated', 'stage-1-macro', 'vdot'],
    },
    phases: [
      { id: 'ai-p1', name: isZh ? '有氧基础巩固' : 'Aerobic Consolidation', type: 'base' as const, startWeek: 1, endWeek: 1, focus: 'Aerobic efficiency & cruise tempo' },
      { id: 'ai-p2', name: isZh ? '阈值与间歇强化' : 'Threshold & VO2 Build', type: 'build' as const, startWeek: 2, endWeek: 3, focus: 'Threshold stamina & VO2max economy' },
      { id: 'ai-p3', name: isZh ? '赛前减量巅峰' : 'Race Taper', type: 'taper' as const, startWeek: 4, endWeek: 4, focus: 'Shed fatigue while staying snappy' },
    ],
    weekOutlines: [
      {
        weekNumber: 1,
        phaseId: 'ai-p1',
        targetDistanceMeters: 44000,
        maxDistanceMeters: 50000,
        targetTss: 270,
        keySessionsSummary: 'Tue: 4×1000m @ I-Pace; Thu: 3×2000m @ T-Pace; Sat: 14km Progression Long Run',
      },
      {
        weekNumber: 2,
        phaseId: 'ai-p2',
        targetDistanceMeters: 50000,
        maxDistanceMeters: 56000,
        targetTss: 315,
        keySessionsSummary: 'Tue: 5×1000m @ I-Pace; Thu: 3×2000m @ T-Pace; Sat: 16km Progression Long Run',
      },
      {
        weekNumber: 3,
        phaseId: 'ai-p2',
        targetDistanceMeters: 54000,
        maxDistanceMeters: 60000,
        targetTss: 345,
        keySessionsSummary: 'Tue: 6×1000m @ I-Pace; Thu: 3×2000m @ T-Pace; Sat: 18km Dress Rehearsal Long Run',
      },
      {
        weekNumber: 4,
        phaseId: 'ai-p3',
        targetDistanceMeters: 36000,
        maxDistanceMeters: 42000,
        targetTss: 230,
        keySessionsSummary: 'Tue: 3×1000m Race Sharpener; Thu: 5km Easy + Strides; Sun: Goal Race',
      },
    ],
  };

  return JSON.stringify(blueprint, null, 2);
}

function buildMockFullPlan(promptText: string, isZh: boolean): string {
  const startDate = getNextMondayIso();
  const raceDate = addDaysIso(startDate, 27);
  const is5k = /(?:^|[^0-9])5\s*(?:k|公里)/i.test(promptText);
  const is10k = /(?:^|[^0-9])10\s*(?:k|公里)/i.test(promptText);
  const isHm = /half\s*marathon|半马|半程马拉松|\bhm\b/i.test(promptText);
  const isFm = /full\s*marathon|全马|全程马拉松|\bfm\b|(?<!half\s)\bmarathon\b/i.test(promptText);
  const goalDist = is5k ? 5000 : is10k ? 10000 : isFm ? 42195 : isHm ? 21097.5 : undefined;
  const goalTime = is5k ? 1170 : is10k ? 2430 : isFm ? 11880 : isHm ? 5610 : undefined;
  const planTitle = is5k
    ? isZh
      ? '4周 5公里训练计划'
      : '4-Week 5K Training Plan'
    : is10k
      ? isZh
        ? '4周 10公里训练计划'
        : '4-Week 10K Training Plan'
      : isFm
        ? isZh
          ? '4周全程马拉松训练计划'
          : '4-Week Marathon Training Plan'
        : isHm
          ? isZh
            ? '4周半程马拉松训练计划'
            : '4-Week Half Marathon Training Plan'
          : isZh
            ? '4周个性化训练计划'
            : '4-Week Personalized Running Plan';
  const goalRace =
    goalDist !== undefined
      ? {
          name: is5k
            ? isZh
              ? '5公里目标'
              : '5K Goal'
            : is10k
              ? isZh
                ? '10公里目标'
                : '10K Goal'
              : isFm
                ? isZh
                  ? '全程马拉松目标'
                  : 'Marathon Goal'
                : isZh
                  ? '半程马拉松目标'
                  : 'Half Marathon Goal',
          date: raceDate,
          distanceMeters: goalDist,
          targetTimeSec: goalTime,
        }
      : undefined;

  const plan: OpenRunnerPlanV1 = {
    schemaVersion: '1.0.0',
    meta: {
      title: planTitle,
      description: isZh
        ? '由 openRunner 离线模拟教练生成的结构化周期计划（OpenRunnerPlanV1），支持动态 VDOT 配速与 A/B 备选方案。'
        : 'Generated by openRunner Offline Mock Coach (OpenRunnerPlanV1) with dynamic VDOT zones and A/B fatigue alternatives.',
      author: 'openRunner AI Coach (Offline Mock)',
      startDate,
      ...(goalRace ? { goalRace } : {}),
      paceSystem: 'vdot',
      pacePolicy: 'dynamic',
      referenceVdot: 49.5,
      tags: ['ai-generated', 'vdot', 'periodized'],
    },
    phases: [
      { id: 'ai-p1', name: 'Base Tune-Up', type: 'base', startWeek: 1, endWeek: 1, focus: 'Aerobic efficiency & cruise tempo' },
      { id: 'ai-p2', name: 'Specificity Build', type: 'build', startWeek: 2, endWeek: 3, focus: 'Threshold stamina & VO2max economy' },
      { id: 'ai-p3', name: 'Taper & Race', type: 'taper', startWeek: 4, endWeek: 4, focus: 'Freshness & neuromuscular pop' },
    ],
    weeks: [1, 2, 3, 4].map((wk) => {
      const phaseId = wk === 1 ? 'ai-p1' : wk <= 3 ? 'ai-p2' : 'ai-p3';
      const targetDist = wk === 1 ? 44000 : wk === 2 ? 50000 : wk === 3 ? 54000 : 36000;
      const maxDist = targetDist + 6000;
      const d = (dow: number) => addDaysIso(startDate, (wk - 1) * 7 + (dow - 1));
      const repeats = wk === 4 ? 3 : wk + 3;

      return {
        weekNumber: wk,
        phaseId,
        targetDistanceMeters: targetDist,
        maxDistanceMeters: maxDist,
        targetTss: Math.round(targetDist / 160),
        notes:
          wk === 4
            ? 'Taper week: reduce mileage 35%, keep strides sharp.'
            : `Week ${wk} progressive aerobic & threshold build.`,
        workouts: [
          {
            id: `ai-wk${wk}-mon`,
            dayOfWeek: 1,
            date: d(1),
            type: 'easy',
            estimatedTss: 42,
            activeVariant: 'A',
            status: 'planned',
            primary: {
              title: `Easy Aerobic ${wk === 4 ? 6 : 8}km`,
              summary: 'Relaxed Zone 2 conversational miles.',
              surface: 'road',
              estimatedDistanceMeters: wk === 4 ? 6000 : 8000,
              estimatedDurationSec: wk === 4 ? 1920 : 2520,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  label: 'Easy Aerobic Run',
                  duration: { kind: 'distance', meters: wk === 4 ? 6000 : 8000 },
                  target: { paceZone: 'E', hrZone: 'Z2' },
                },
              ],
            },
            alternative: {
              title: '30 min Recovery Flush',
              summary: 'Shorter shakeout option.',
              surface: 'any',
              estimatedDistanceMeters: 5000,
              estimatedDurationSec: 1800,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  label: 'Recovery Flush',
                  duration: { kind: 'time', seconds: 1800 },
                  target: { paceZone: 'RECOVERY' },
                },
              ],
            },
          },
          {
            id: `ai-wk${wk}-tue`,
            dayOfWeek: 2,
            date: d(2),
            type: 'interval',
            estimatedTss: wk === 4 ? 46 : 78,
            activeVariant: 'A',
            status: 'planned',
            primary: {
              title: `Structured ${repeats} × 1000m @ I-Pace`,
              summary: 'VO2max aerobic power repeats with 400m recovery jogs.',
              surface: 'track',
              estimatedDistanceMeters: 4000 + repeats * 1400,
              estimatedDurationSec: 1200 + repeats * 360,
              steps: [
                { kind: 'step', role: 'warmup', label: '2km Warmup', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
                {
                  kind: 'repeat',
                  label: `${repeats} × 1000m Intervals`,
                  repeats,
                  steps: [
                    { kind: 'step', role: 'work', label: '1000m @ I-Pace', duration: { kind: 'distance', meters: 1000 }, target: { paceZone: 'I', hrZone: 'Z5' } },
                    { kind: 'step', role: 'recovery', label: '400m Jog', duration: { kind: 'distance', meters: 400 }, target: { paceZone: 'RECOVERY' } },
                  ],
                },
                { kind: 'step', role: 'cooldown', label: '2km Cooldown', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
              ],
            },
            alternative: {
              title: 'Treadmill 5 × 3min @ T-Pace',
              summary: 'Indoor-friendly lactate threshold alternative.',
              surface: 'treadmill',
              estimatedDistanceMeters: 8500,
              estimatedDurationSec: 2550,
              steps: [
                { kind: 'step', role: 'warmup', label: '10min Warmup', duration: { kind: 'time', seconds: 600 }, target: { paceZone: 'E' } },
                {
                  kind: 'repeat',
                  label: '5 × 3min Tempo',
                  repeats: 5,
                  steps: [
                    { kind: 'step', role: 'work', label: '3min @ T-Pace', duration: { kind: 'time', seconds: 180 }, target: { paceZone: 'T' } },
                    { kind: 'step', role: 'recovery', label: '90s Recovery', duration: { kind: 'time', seconds: 90 }, target: { paceZone: 'RECOVERY' } },
                  ],
                },
                { kind: 'step', role: 'cooldown', label: '10min Cooldown', duration: { kind: 'time', seconds: 600 }, target: { paceZone: 'E' } },
              ],
            },
          },
          {
            id: `ai-wk${wk}-thu`,
            dayOfWeek: 4,
            date: d(4),
            type: 'threshold',
            estimatedTss: wk === 4 ? 32 : 70,
            activeVariant: 'A',
            status: 'planned',
            primary: {
              title: wk === 4 ? '5km Easy + 4×15s Strides' : 'Threshold Cruise 3 × 2000m @ T',
              summary: wk === 4 ? 'Keep legs snappy before race weekend.' : 'Sustained HM lactate threshold control.',
              surface: 'road',
              estimatedDistanceMeters: wk === 4 ? 5000 : 10500,
              estimatedDurationSec: wk === 4 ? 1620 : 2940,
              steps:
                wk === 4
                  ? [{ kind: 'step', role: 'work', label: '5km Easy', duration: { kind: 'distance', meters: 5000 }, target: { paceZone: 'E' } }]
                  : [
                      { kind: 'step', role: 'warmup', label: '2km Warmup', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
                      {
                        kind: 'repeat',
                        label: '3 × 2000m @ T-Pace',
                        repeats: 3,
                        steps: [
                          { kind: 'step', role: 'work', label: '2000m @ T-Pace', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'T' } },
                          { kind: 'step', role: 'recovery', label: '2min Float', duration: { kind: 'time', seconds: 120 }, target: { paceZone: 'RECOVERY' } },
                        ],
                      },
                      { kind: 'step', role: 'cooldown', label: '2km Cooldown', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
                    ],
            },
            alternative: {
              title: 'Easy 7km Aerobic',
              summary: 'Fatigue protection substitute.',
              surface: 'road',
              estimatedDistanceMeters: 7000,
              estimatedDurationSec: 2240,
              steps: [{ kind: 'step', role: 'work', label: '7km Easy', duration: { kind: 'distance', meters: 7000 }, target: { paceZone: 'E' } }],
            },
          },
          {
            id: `ai-wk${wk}-sat`,
            dayOfWeek: 6,
            date: d(6),
            type: wk === 4 ? 'recovery' : 'long',
            estimatedTss: wk === 4 ? 18 : 88 + wk * 6,
            activeVariant: 'A',
            status: 'planned',
            primary: {
              title: wk === 4 ? 'Pre-Race 3km Shakeout' : `${12 + wk * 2}km Progression Long Run`,
              summary: wk === 4 ? 'Easy 15 min jog + 2 light strides.' : 'Finish the last 4km at Marathon Pace.',
              surface: 'road',
              estimatedDistanceMeters: wk === 4 ? 3000 : (12 + wk * 2) * 1000,
              estimatedDurationSec: wk === 4 ? 960 : (12 + wk * 2) * 295,
              steps:
                wk === 4
                  ? [{ kind: 'step', role: 'work', label: '3km Shakeout', duration: { kind: 'distance', meters: 3000 }, target: { paceZone: 'RECOVERY' } }]
                  : [
                      { kind: 'step', role: 'work', label: `${8 + wk * 2}km Easy`, duration: { kind: 'distance', meters: (8 + wk * 2) * 1000 }, target: { paceZone: 'E' } },
                      { kind: 'step', role: 'work', label: '4km Finish @ M', duration: { kind: 'distance', meters: 4000 }, target: { paceZone: 'M' } },
                    ],
            },
          },
          ...(wk === 4 && goalDist !== undefined
            ? [
                {
                  id: 'ai-wk4-race',
                  dayOfWeek: 7,
                  date: d(7),
                  type: 'race' as const,
                  estimatedTss: 140,
                  activeVariant: 'A' as const,
                  status: 'planned' as const,
                  primary: {
                    title: goalRace
                      ? isZh
                        ? `目标测试：${goalRace.name}`
                        : `Goal Effort: ${goalRace.name}`
                      : isZh
                        ? '阶段验收跑'
                        : 'Cycle Time Trial',
                    summary: 'Execute even splits and finish strong!',
                    surface: 'road' as const,
                    estimatedDistanceMeters: goalDist,
                    estimatedDurationSec: goalTime ?? 3600,
                    steps: [
                      {
                        kind: 'step' as const,
                        role: 'work' as const,
                        label: 'Race Effort',
                        duration: { kind: 'distance' as const, meters: goalDist },
                        target: { paceZone: 'T' as const },
                      },
                    ],
                  },
                },
              ]
            : []),
        ],
      };
    }),
  };

  return JSON.stringify(plan, null, 2);
}

function buildMockPlanPatch(
  promptText: string,
  options?: AiCompletionOptions,
): string {
  const isZh = options?.locale === 'zh-CN' || containsChinese(promptText);
  const plan = options?.activePlan;
  const planId = options?.activePlanId ?? 'plan-hm-build-v1';

  const todayIso = formatIsoDate(new Date());
  let targetWeekNum = 3;
  let swapWorkoutId = 'wk3-thu-threshold';
  let skipWorkoutId = 'wk3-fri-recovery';

  if (plan) {
    const allWorkouts = plan.weeks.flatMap((w) =>
      w.workouts.map((wo) => ({ weekNumber: w.weekNumber, workout: wo })),
    );
    const upcomingWithAlt = allWorkouts.find(
      (item) =>
        item.workout.status !== 'completed' &&
        (item.workout.date ?? '') >= todayIso &&
        Boolean(item.workout.alternative),
    );
    if (upcomingWithAlt) {
      targetWeekNum = upcomingWithAlt.weekNumber;
      swapWorkoutId = upcomingWithAlt.workout.id;
    }
    const nextRecovery = allWorkouts.find(
      (item) =>
        item.workout.id !== swapWorkoutId &&
        item.workout.status !== 'completed' &&
        (item.workout.date ?? '') >= todayIso &&
        item.workout.type !== 'race',
    );
    if (nextRecovery) {
      skipWorkoutId = nextRecovery.workout.id;
    }
  }

  const isColdOrCut = /cold|sick|ill|reduce|cut|30%|感冒|生病|减量/i.test(promptText);
  const patch: OpenRunnerPatchV1 = isColdOrCut
    ? {
        schemaVersion: '1.0.0',
        planId,
        rationale: isZh
          ? '检测到身体不适/感冒恢复需求：将本周总跑量下调 30%，将下一节强度课切换为温和的 Plan B，并跳过一次辅助课表以优先恢复免疫系统。'
          : 'Prioritizing recovery while fighting a cold: reducing this week’s volume by 30%, switching the upcoming quality workout to Plan B, and skipping an auxiliary session to protect aerobic fitness.',
        operations: [
          { op: 'scale_week_volume', weekNumber: targetWeekNum, scaleFactor: 0.7 },
          { op: 'swap_variant', workoutId: swapWorkoutId, variant: 'B' },
          { op: 'set_status', workoutId: skipWorkoutId, status: 'skipped' },
        ],
      }
    : {
        schemaVersion: '1.0.0',
        planId,
        rationale: isZh
          ? '根据近期疲劳度反馈，将下一节重点强度课切换为备选 B 方案，同时将本周跑量微调至 85%，确保周末长距离高质量完成。'
          : 'Managing cumulative leg fatigue by switching the next quality session to Plan B and moderating weekly volume to 85% so you stay fresh for the weekend long run.',
        operations: [
          { op: 'swap_variant', workoutId: swapWorkoutId, variant: 'B' },
          { op: 'scale_week_volume', weekNumber: targetWeekNum, scaleFactor: 0.85 },
        ],
      };

  return JSON.stringify(patch, null, 2);
}

function buildOfflineMockResponse(
  messages: AiChatMessage[],
  options?: AiCompletionOptions,
): string {
  const combined = messages.map((m) => m.content).join('\n');
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const isZh = options?.locale === 'zh-CN' || containsChinese(lastUser);

  if (/stage\s*1|macro\s*(blueprint|outline|periodization)|周期蓝图/i.test(combined)) {
    return buildMockMacroBlueprint(lastUser, isZh);
  }

  if (
    /OpenRunnerPatchV1|swap_variant|scale_week_volume|cold|sick|tired|fatigu|reduce|swap|plan b|感冒|疲劳|减量|B\s*方案|调整/i.test(
      lastUser + (options?.jsonMode ? combined : ''),
    ) &&
    !/generate.*plan|stage\s*2|full\s*plan|生成.*计划/i.test(lastUser)
  ) {
    const patchJson = buildMockPlanPatch(lastUser, options);
    if (options?.jsonMode) {
      return patchJson;
    }
    return isZh
      ? `我已结合你当前的课表和近期负荷，生成了一份可直接预览对比的调整方案（OpenRunnerPatchV1）：\n\n\`\`\`json\n${patchJson}\n\`\`\`\n\n点击下方 **查看 Diff 预览** 确认后即可应用到训练日历。`
      : `I prepared a structured adjustment patch (\`OpenRunnerPatchV1\`) tailored to your active schedule:\n\n\`\`\`json\n${patchJson}\n\`\`\`\n\nTap **Preview Diff** below to review every before/after change before applying.`;
  }

  if (
    /stage\s*2|OpenRunnerPlanV1|generate.*plan|build.*plan|half marathon|5k|10k|marathon|生成.*计划|制定.*计划/i.test(
      lastUser + (options?.jsonMode ? combined : ''),
    )
  ) {
    const planJson = buildMockFullPlan(lastUser, isZh);
    if (options?.jsonMode) {
      return planJson;
    }
    return isZh
      ? `已为你生成符合 \`OpenRunnerPlanV1\` 规范的 4 周动态配速强化计划：\n\n\`\`\`json\n${planJson}\n\`\`\`\n\n（当前为离线模拟教练模式；在「模型配置」填入 OpenAI / Claude / Gemini Key 或局域网 Ollama 地址即可切换实时大模型。）`
      : `Here is your schema-valid 4-week \`OpenRunnerPlanV1\` training plan with dynamic VDOT paces and A/B variants:\n\n\`\`\`json\n${planJson}\n\`\`\`\n\n*(Offline Mock Coach active — add an API key or LAN Ollama URL in AI Providers anytime for live model inference.)*`;
  }

  if (isZh) {
    return [
      '【离线模拟教练分析】',
      '1. **当前跑力锚点 (VDOT 49.5)**：你的轻松跑 E 配速建议控制在 5:02–5:20/km，乳酸阈值 T 配速约 4:12–4:18/km，间歇 I 配速约 3:52–3:59/km。',
      '2. **体能与疲劳 (CTL / ATL / TSB)**：近期 16km 渐加速长距离带来了良性超量刺激；如果未来两天晨起静息心率偏高 5 bpm 以上，建议将周四阈值课切换为「方案 B」。',
      '3. **下一步建议**：你可以直接对我说「我感冒了，本周减量 30% 并把周四换成 B 方案」来测试 **Diff 变更对比预览**，或前往「两阶段生计划」体验宏观蓝图 + 课表展开！',
    ].join('\n\n');
  }

  return [
    '**Offline Mock Coach Analysis**',
    '1. **Fitness Anchor (VDOT 49.5)**: Keep Easy (E) runs relaxed around `5:02–5:20/km`, Threshold (T) cruises near `4:12–4:18/km`, and VO2max Intervals (I) around `3:52–3:59/km`.',
    '2. **Fitness & Form (CTL / ATL / TSB)**: Your recent 16km progression long run built solid aerobic momentum. If legs feel heavy midweek, flip Thursday Threshold to **Plan B** to protect Saturday’s dress rehearsal.',
    '3. **Try interactive tools**: Ask me *"I caught a cold, reduce this week 30% and swap Thursday to Plan B"* to test the **Patch Diff Preview**, or open **2-Stage Plan** to generate a full schema-validated training cycle!',
  ].join('\n\n');
}

// ============================================================================
// Unified Live HTTP Dispatchers (OpenAI-Compat, Anthropic, Gemini)
// ============================================================================

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function createAbortError(message = 'Request aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw createAbortError('Request cancelled by user');
  }

  const controller = new AbortController();
  let abortedByUser = false;
  const onExternalAbort = () => {
    abortedByUser = true;
    controller.abort();
  };
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (abortedByUser || externalSignal?.aborted) {
      throw createAbortError('Request cancelled by user');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

function buildOfflineMockAgentTurn(
  messages: AiChatMessage[],
  options?: AiCompletionOptions,
): { content: string; toolCalls?: AgentToolCall[] } | null {
  if (!options?.tools || options.tools.length === 0) return null;

  const lastMsg = messages[messages.length - 1];
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const isZh = options?.locale === 'zh-CN' || containsChinese(lastUser);

  // Round 2: tool results already arrived — produce a grounded final answer
  if (lastMsg?.role === 'tool') {
    const toolMsgs = messages.filter((m) => m.role === 'tool');
    const summaryLines = toolMsgs.slice(-6).map((tm) => {
      let short = tm.content;
      try {
        const parsed = JSON.parse(tm.content) as { summary?: string; ok?: boolean; error?: string };
        short = parsed.summary ?? parsed.error ?? (parsed.ok ? 'OK' : short.slice(0, 140));
      } catch {
        short = short.slice(0, 140);
      }
      return `- **\`${tm.name ?? 'tool'}\`**：${short}`;
    });

    return {
      content: isZh
        ? [
            '### 已完成整理与执行（离线模拟代理）',
            ...summaryLines,
            '',
            '所有变更已直接同步至本地数据库并更新 **跑者记忆**（可在顶部「记忆」按钮中随时查看或编辑）。',
          ].join('\n')
        : [
            '### Completed (Offline Mock Agent)',
            ...summaryLines,
            '',
            'All updates have been persisted locally and recorded in **Coach Memory**.',
          ].join('\n'),
    };
  }

  // Round 1: detect tool-worthy requests deterministically
  if (/整理|盘点|画像|memory|记忆|重算|校准|recalc|organize/i.test(lastUser)) {
    const calls: AgentToolCall[] = [
      { id: `mock-tc-1-${Date.now()}`, name: 'get_full_athlete_digest', arguments: {} },
    ];
    if (/重算|校准|负荷|体能|recalc|calibrat/i.test(lastUser)) {
      calls.push({
        id: `mock-tc-2-${Date.now()}`,
        name: 'recalculate_metrics',
        arguments: {
          forceActivityLoad: true,
          recomputeFitnessCurve: true,
          recomputeShoes: true,
          rescanPrs: true,
        },
      });
    }
    calls.push({
      id: `mock-tc-3-${Date.now()}`,
      name: 'update_coach_memory',
      arguments: {
        runnerSummary: isZh
          ? '已完成全量训练数据整理与负荷重算，建议持续保持有氧基础并关注恢复状态。'
          : 'Completed full training history digest and load recalculation.',
        upsertEntries: [
          {
            category: 'data_summary',
            content: isZh
              ? '已通过全量数据整理核查跑量、配速分布、PR 进展与跑鞋里程。'
              : 'Reviewed lifetime mileage, pace zone mix, PR progression, and shoe rotation.',
          },
        ],
        markOrganized: true,
      },
    });
    return {
      content: isZh ? '正在读取你的全部运动数据并执行重算与整理…' : 'Reading full data and running recalculation…',
      toolCalls: calls,
    };
  }

  if (/查.*跑|全部.*记录|历史.*跑步|list.*runs|query.*activit/i.test(lastUser)) {
    return {
      content: isZh ? '正在检索全部跑步记录…' : 'Querying recorded activities…',
      toolCalls: [
        { id: `mock-q-${Date.now()}`, name: 'query_activities', arguments: { limit: 20 } },
      ],
    };
  }

  return null;
}

function injectPromptToolsIntoMessages(
  messages: AiChatMessage[],
  tools: readonly AgentToolDefinition[],
  locale: Locale,
): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const instructions = buildPromptToolsInstructions(tools, locale);
  const out: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
  let injected = false;

  for (const m of messages) {
    if (m.role === 'system' && !injected) {
      out.push({ role: 'system', content: `${m.content}\n\n${instructions}` });
      injected = true;
    } else if (m.role === 'tool') {
      const content = `[TOOL_RESULT name="${m.name ?? 'tool'}"]\n${m.content}\n[/TOOL_RESULT]`;
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user') {
        prev.content = `${prev.content}\n\n${content}`;
      } else {
        out.push({ role: 'user', content });
      }
    } else if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
      const tags = m.tool_calls
        .map((tc) => `<tool_call>${JSON.stringify({ name: tc.name, arguments: tc.arguments })}</tool_call>`)
        .join('\n');
      out.push({ role: 'assistant', content: [m.content, tags].filter(Boolean).join('\n') });
    } else {
      const role: 'system' | 'user' | 'assistant' =
        m.role === 'system' ? 'system' : m.role === 'assistant' ? 'assistant' : 'user';
      out.push({ role, content: m.content });
    }
  }

  if (!injected) {
    out.unshift({ role: 'system', content: instructions });
  }
  return out;
}

function parseNativeOpenAiToolCalls(rawCalls: unknown): AgentToolCall[] {
  if (!Array.isArray(rawCalls)) return [];
  const parsed: AgentToolCall[] = [];
  for (let i = 0; i < rawCalls.length; i += 1) {
    const tc = rawCalls[i] as {
      id?: string;
      function?: { name?: string; arguments?: string | Record<string, unknown> };
    };
    const name = tc?.function?.name;
    if (!name || typeof name !== 'string') continue;
    let args: Record<string, unknown> = {};
    const rawArgs = tc.function?.arguments;
    if (typeof rawArgs === 'string' && rawArgs.trim()) {
      try {
        const obj = JSON.parse(rawArgs) as unknown;
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          args = obj as Record<string, unknown>;
        }
      } catch {
        args = {};
      }
    } else if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
      args = rawArgs as Record<string, unknown>;
    }
    parsed.push({
      id: typeof tc.id === 'string' && tc.id.trim() ? tc.id : `tc-${Date.now()}-${i}`,
      name: name.trim(),
      arguments: args,
    });
  }
  return parsed;
}

async function callOpenAiCompat(
  provider: AiProviderConfig,
  apiKey: string | null,
  messages: AiChatMessage[],
  options: AiCompletionOptions,
): Promise<{
  content: string;
  toolCalls?: AgentToolCall[];
  usedFallbackToolPrompt?: boolean;
  usage?: AiCompletionResult['usage'];
}> {
  const base = normalizeBaseUrl(provider.baseUrl);
  const url = base.endsWith('/chat/completions')
    ? base
    : /^https?:\/\/[^/]+$/i.test(base)
      ? `${base}/v1/chat/completions`
      : `${base}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(provider.customHeaders ?? {}),
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const isLocal = isLocalNetworkUrl(provider.baseUrl);
  const hasTools = Boolean(options.tools && options.tools.length > 0);
  const usePromptFallback = hasTools && Boolean(options.preferPromptTools);

  const wireMessages = usePromptFallback
    ? injectPromptToolsIntoMessages(messages, options.tools!, options.locale ?? 'zh-CN')
    : messages.map((m) => {
        if (m.role === 'tool') {
          return {
            role: 'tool',
            tool_call_id: m.tool_call_id ?? 'tc-unknown',
            name: m.name ?? 'tool',
            content: m.content,
          };
        }
        if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
          return {
            role: 'assistant',
            content: m.content || null,
            tool_calls: m.tool_calls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: {
                name: tc.name,
                arguments: JSON.stringify(tc.arguments ?? {}),
              },
            })),
          };
        }
        return { role: m.role, content: m.content };
      });

  const maxTokens = isLocal
    ? options.jsonMode
      ? Math.max(options.maxTokens ?? 16384, 16384)
      : (options.maxTokens ?? 8192)
    : (options.maxTokens ?? 4096);

  const body: Record<string, unknown> = {
    model: provider.modelId,
    messages: wireMessages,
    temperature: options.temperature ?? 0.4,
    max_tokens: maxTokens,
  };
  if (options.jsonMode && !options.disableResponseFormat) {
    body.response_format = { type: 'json_object' };
  }
  if (hasTools && !usePromptFallback) {
    body.tools = formatToolsForOpenAi(options.tools);
    body.tool_choice = 'auto';
  }

  const defaultTimeoutMs = isLocal ? 300000 : 60000;
  const res = await fetchWithTimeout(
    url,
    { method: 'POST', headers, body: JSON.stringify(body) },
    options.timeoutMs ?? defaultTimeoutMs,
    options.signal,
  );

  // Automatic fallback for local llama-server / providers lacking native tool calling
  if (
    !res.ok &&
    hasTools &&
    !usePromptFallback &&
    (res.status === 400 || res.status === 404 || res.status === 422 || res.status === 500)
  ) {
    return callOpenAiCompat(provider, apiKey, messages, {
      ...options,
      preferPromptTools: true,
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (
      options.jsonMode &&
      !options.disableResponseFormat &&
      (res.status === 502 || res.status === 400 || res.status === 422) &&
      /structured_output_failed|finish_reason=length|response_format|json_object/i.test(errText)
    ) {
      return callOpenAiCompat(provider, apiKey, messages, {
        ...options,
        disableResponseFormat: true,
        maxTokens: isLocal ? 16384 : Math.max(options.maxTokens ?? 8192, 8192),
      });
    }
    throw new Error(`OpenAI-compat HTTP ${res.status}: ${errText.slice(0, 280)}`);
  }

  const json = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        reasoning_content?: string | null;
        tool_calls?: unknown;
      };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };

  const msg = json.choices?.[0]?.message;
  const rawContent = typeof msg?.content === 'string' ? msg.content : '';
  const strippedContent = stripLlmThinkingTags(rawContent);
  const reasoningText = typeof msg?.reasoning_content === 'string' ? msg.reasoning_content.trim() : '';
  const strippedReasoning = reasoningText ? stripLlmThinkingTags(reasoningText) || reasoningText : '';
  const nativeCalls = parseNativeOpenAiToolCalls(msg?.tool_calls);
  const promptCalls =
    nativeCalls.length === 0 && hasTools ? extractPromptToolCalls(strippedContent) : [];
  const toolCalls = nativeCalls.length > 0 ? nativeCalls : promptCalls;
  const visibleContent =
    promptCalls.length > 0 ? stripToolCallMarkup(strippedContent) : strippedContent;
  const content =
    visibleContent ||
    (toolCalls.length === 0 && (options.allowReasoningFallback || isLocal)
      ? strippedReasoning
      : '');

  if (!content && toolCalls.length === 0) {
    throw new Error('Empty response content from OpenAI-compatible provider.');
  }

  return {
    content,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(usePromptFallback ? { usedFallbackToolPrompt: true } : {}),
    usage: json.usage
      ? {
          promptTokens: json.usage.prompt_tokens,
          completionTokens: json.usage.completion_tokens,
          totalTokens: json.usage.total_tokens,
        }
      : undefined,
  };
}

async function callAnthropic(
  provider: AiProviderConfig,
  apiKey: string,
  messages: AiChatMessage[],
  options: AiCompletionOptions,
): Promise<{
  content: string;
  toolCalls?: AgentToolCall[];
  usage?: AiCompletionResult['usage'];
}> {
  const base = normalizeBaseUrl(provider.baseUrl);
  const url = base.endsWith('/messages')
    ? base
    : base.endsWith('/v1')
      ? `${base}/messages`
      : `${base}/v1/messages`;

  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const chatMessages: Array<{ role: 'assistant' | 'user'; content: unknown }> = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
      const blocks: Array<Record<string, unknown>> = [];
      if (m.content.trim()) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.tool_calls) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments ?? {} });
      }
      chatMessages.push({ role: 'assistant', content: blocks });
    } else if (m.role === 'tool') {
      const resultBlock = {
        type: 'tool_result',
        tool_use_id: m.tool_call_id ?? 'tc-unknown',
        content: m.content,
      };
      const prev = chatMessages[chatMessages.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        (prev.content as Array<unknown>).push(resultBlock);
      } else {
        chatMessages.push({ role: 'user', content: [resultBlock] });
      }
    } else {
      chatMessages.push({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      });
    }
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
    ...(provider.customHeaders ?? {}),
  };

  const hasTools = Boolean(options.tools && options.tools.length > 0);
  const body: Record<string, unknown> = {
    model: provider.modelId,
    max_tokens: options.maxTokens ?? 2400,
    temperature: options.temperature ?? 0.4,
    messages: chatMessages.length > 0 ? chatMessages : [{ role: 'user', content: 'Hello' }],
  };
  if (systemText) {
    body.system = systemText;
  }
  if (hasTools) {
    body.tools = formatToolsForAnthropic(options.tools);
  }

  const defaultTimeoutMs = isLocalNetworkUrl(provider.baseUrl) ? 180000 : 45000;
  const res = await fetchWithTimeout(
    url,
    { method: 'POST', headers, body: JSON.stringify(body) },
    options.timeoutMs ?? defaultTimeoutMs,
    options.signal,
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Anthropic HTTP ${res.status}: ${errText.slice(0, 280)}`);
  }

  const json = (await res.json()) as {
    content?: Array<{ type?: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };

  const blocks = json.content ?? [];
  const rawText = blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text ?? '')
    .join('\n');

  const nativeCalls: AgentToolCall[] = blocks
    .filter((b) => b.type === 'tool_use' && typeof b.name === 'string')
    .map((b, i) => ({
      id: b.id ?? `ant-${Date.now()}-${i}`,
      name: b.name!,
      arguments: b.input && typeof b.input === 'object' ? b.input : {},
    }));

  const promptCalls = nativeCalls.length === 0 && hasTools ? extractPromptToolCalls(rawText) : [];
  const toolCalls = nativeCalls.length > 0 ? nativeCalls : promptCalls;
  const content = promptCalls.length > 0 ? stripToolCallMarkup(rawText) : rawText;

  if (!content && toolCalls.length === 0) {
    throw new Error('Empty response content from Anthropic API.');
  }

  return {
    content,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    usage: json.usage
      ? {
          promptTokens: json.usage.input_tokens,
          completionTokens: json.usage.output_tokens,
          totalTokens: (json.usage.input_tokens ?? 0) + (json.usage.output_tokens ?? 0),
        }
      : undefined,
  };
}

async function callGemini(
  provider: AiProviderConfig,
  apiKey: string | null,
  messages: AiChatMessage[],
  options: AiCompletionOptions,
  bearerToken: string | null = null,
): Promise<{
  content: string;
  toolCalls?: AgentToolCall[];
  usage?: AiCompletionResult['usage'];
}> {
  const base = normalizeBaseUrl(provider.baseUrl);
  const url = base.includes(':generateContent')
    ? base
    : `${base}/models/${encodeURIComponent(provider.modelId)}:generateContent`;

  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const contents: Array<{ role: 'model' | 'user'; parts: Array<Record<string, unknown>> }> = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
      const parts: Array<Record<string, unknown>> = [];
      if (m.content.trim()) parts.push({ text: m.content });
      for (const tc of m.tool_calls) {
        parts.push({ functionCall: { name: tc.name, args: tc.arguments ?? {} } });
      }
      contents.push({ role: 'model', parts });
    } else if (m.role === 'tool') {
      let responseObj: Record<string, unknown>;
      try {
        const parsed = JSON.parse(m.content) as unknown;
        responseObj =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : { result: parsed };
      } catch {
        responseObj = { result: m.content };
      }
      contents.push({
        role: 'user',
        parts: [{ functionResponse: { name: m.name ?? 'tool', response: responseObj } }],
      });
    } else {
      contents.push({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      });
    }
  }

  const generationConfig: Record<string, unknown> = {
    temperature: options.temperature ?? 0.4,
    maxOutputTokens: options.maxTokens ?? (options.jsonMode ? 8192 : 4096),
  };
  if (options.jsonMode) {
    generationConfig.responseMimeType = 'application/json';
  }

  const hasTools = Boolean(options.tools && options.tools.length > 0);
  const body: Record<string, unknown> = {
    contents: contents.length > 0 ? contents : [{ role: 'user', parts: [{ text: 'Hello' }] }],
    generationConfig,
  };
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] };
  }
  if (hasTools) {
    body.tools = formatToolsForGemini(options.tools);
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(provider.customHeaders ?? {}),
  };
  if (apiKey) {
    headers['x-goog-api-key'] = apiKey;
  } else if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }

  const defaultTimeoutMs = isLocalNetworkUrl(provider.baseUrl) ? 180000 : 45000;
  const res = await fetchWithTimeout(
    url,
    { method: 'POST', headers, body: JSON.stringify(body) },
    options.timeoutMs ?? defaultTimeoutMs,
    options.signal,
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 280)}`);
  }

  const json = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
          functionCall?: { name?: string; args?: Record<string, unknown> };
        }>;
      };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  };

  const parts = json.candidates?.[0]?.content?.parts ?? [];
  const rawText = parts
    .filter((p) => typeof p.text === 'string')
    .map((p) => p.text ?? '')
    .join('\n');
  const nativeCalls: AgentToolCall[] = parts
    .filter((p) => p.functionCall && typeof p.functionCall.name === 'string')
    .map((p, i) => ({
      id: `gem-${Date.now()}-${i}`,
      name: p.functionCall!.name!,
      arguments:
        p.functionCall!.args && typeof p.functionCall!.args === 'object'
          ? p.functionCall!.args
          : {},
    }));

  const promptCalls = nativeCalls.length === 0 && hasTools ? extractPromptToolCalls(rawText) : [];
  const toolCalls = nativeCalls.length > 0 ? nativeCalls : promptCalls;
  const content = promptCalls.length > 0 ? stripToolCallMarkup(rawText) : rawText;

  if (!content && toolCalls.length === 0) {
    throw new Error('Empty response content from Gemini API.');
  }

  return {
    content,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    usage: json.usageMetadata
      ? {
          promptTokens: json.usageMetadata.promptTokenCount,
          completionTokens: json.usageMetadata.candidatesTokenCount,
          totalTokens: json.usageMetadata.totalTokenCount,
        }
      : undefined,
  };
}

export async function isProviderMockFallback(provider: AiProviderConfig | null): Promise<boolean> {
  if (!provider) return true;
  const key = provider.apiKey?.trim() || (await getProviderApiKey(provider.id));
  if (key && key.length > 0) return false;
  if (
    (provider.providerType === 'openai_compat' || provider.providerType === 'gemini') &&
    isLocalNetworkUrl(provider.baseUrl)
  ) {
    return false;
  }
  return true;
}

export async function sendChatCompletion(
  provider: AiProviderConfig | null,
  messages: AiChatMessage[],
  options: AiCompletionOptions = {},
): Promise<AiCompletionResult> {
  const startedMs = Date.now();

  const resolvedKey = provider
    ? provider.apiKey?.trim() || (await getProviderApiKey(provider.id))
    : null;

  const isLocalProxyEligible =
    Boolean(provider) &&
    (provider!.providerType === 'openai_compat' || provider!.providerType === 'gemini') &&
    isLocalNetworkUrl(provider!.baseUrl);

  const useMock =
    options.forceMock ||
    !provider ||
    (!resolvedKey && !isLocalProxyEligible);

  if (useMock) {
    // Brief realistic thinking delay so UI loading transitions feel crisp
    await new Promise((resolve) => setTimeout(resolve, 220));
    const isZh = options.locale === 'zh-CN';
    const mockAgentTurn = buildOfflineMockAgentTurn(messages, options);
    const content = mockAgentTurn ? mockAgentTurn.content : buildOfflineMockResponse(messages, options);
    return {
      content,
      ...(mockAgentTurn?.toolCalls ? { toolCalls: mockAgentTurn.toolCalls } : {}),
      model: 'openrunner-offline-mock-v1',
      providerName: provider
        ? `${provider.name}${isZh ? '（离线模拟）' : ' (Offline Mock)'}`
        : isZh
          ? '离线模拟教练'
          : 'Offline Mock Coach',
      isMock: true,
      latencyMs: Date.now() - startedMs,
    };
  }

  let result: {
    content: string;
    toolCalls?: AgentToolCall[];
    usedFallbackToolPrompt?: boolean;
    usage?: AiCompletionResult['usage'];
  };

  if (provider.providerType === 'anthropic') {
    result = await callAnthropic(provider, resolvedKey ?? '', messages, options);
  } else if (provider.providerType === 'gemini') {
    const homelabBearer =
      !resolvedKey && isLocalNetworkUrl(provider.baseUrl)
        ? await getHomelabSyncBearerToken(provider.baseUrl)
        : null;
    result = await callGemini(provider, resolvedKey, messages, options, homelabBearer);
  } else {
    const effectiveKey =
      resolvedKey ||
      (isLocalNetworkUrl(provider.baseUrl)
        ? await getHomelabSyncBearerToken(provider.baseUrl)
        : null);
    result = await callOpenAiCompat(provider, effectiveKey, messages, options);
  }

  return {
    content: result.content,
    ...(result.toolCalls ? { toolCalls: result.toolCalls } : {}),
    ...(result.usedFallbackToolPrompt ? { usedFallbackToolPrompt: true } : {}),
    model: provider.modelId,
    providerName: provider.name,
    isMock: false,
    latencyMs: Date.now() - startedMs,
    usage: result.usage,
  };
}

export async function testProviderConnection(
  provider: AiProviderConfig,
  locale: Locale = 'en',
): Promise<ProviderTestResult> {
  const isZh = locale === 'zh-CN';
  const startedMs = Date.now();
  const resolvedKey = provider.apiKey?.trim() || (await getProviderApiKey(provider.id));
  const isLocal =
    (provider.providerType === 'openai_compat' || provider.providerType === 'gemini') &&
    isLocalNetworkUrl(provider.baseUrl);
  const useExpandedProbeTokens = isLocal || provider.providerType === 'gemini';

  if (!resolvedKey && !isLocal) {
    return {
      ok: true,
      isMock: true,
      latencyMs: Date.now() - startedMs,
      message: isZh
        ? '未填写 API Key — 当前处于离线模拟教练模式。'
        : 'No API key set — Offline Mock Coach mode is active and ready.',
    };
  }

  try {
    const res = await sendChatCompletion(
      { ...provider, apiKey: resolvedKey ?? undefined },
      [{ role: 'user', content: 'Reply with OK' }],
      {
        maxTokens: useExpandedProbeTokens ? 512 : 128,
        temperature: 0,
        timeoutMs: isLocal ? 90000 : 15000,
        allowReasoningFallback: true,
        locale,
      },
    );
    return {
      ok: true,
      isMock: res.isMock,
      latencyMs: res.latencyMs,
      message: isZh
        ? `已成功连接模型 ${provider.modelId}`
        : `Connected to ${provider.modelId}`,
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAtFallback(startedMs),
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function startedAtFallback(startedMs: number): number {
  return startedMs;
}
