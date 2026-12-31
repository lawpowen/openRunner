import type { Locale } from '../types';

export type AgentToolCategory = 'read' | 'write' | 'control' | 'destructive';

export interface AgentToolParameterProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  description?: string;
  enum?: readonly string[];
  items?: Record<string, unknown>;
  properties?: Record<string, AgentToolParameterProperty>;
  required?: readonly string[];
}

export interface AgentToolDefinition {
  name: string;
  category: AgentToolCategory;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, AgentToolParameterProperty>;
    required?: readonly string[];
  };
}

export interface AgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export const OPENRUNNER_AGENT_TOOLS: readonly AgentToolDefinition[] = [
  // ---- READ TOOLS (7) ----
  {
    name: 'get_full_athlete_digest',
    category: 'read',
    description:
      'Returns the complete training history digest across ALL activities: lifetime totals, 8-week volume/load trend, 6-month trend, pace-zone mix, consistency, realistic calibrated VDOT & 5K/10K/HM/FM race predictions, PR progression, and data-quality flags.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'query_activities',
    category: 'read',
    description:
      'Queries ALL recorded running activities with optional filters (date range, distance, source, missing HR, keyword) plus pagination and aggregate totals.',
    parameters: {
      type: 'object',
      properties: {
        startDate: { type: 'string', description: 'Inclusive YYYY-MM-DD start date.' },
        endDate: { type: 'string', description: 'Inclusive YYYY-MM-DD end date.' },
        minDistanceKm: { type: 'number', description: 'Minimum distance in km.' },
        maxDistanceKm: { type: 'number', description: 'Maximum distance in km.' },
        source: { type: 'string', description: 'Optional activity source filter (phone_gps, treadmill, gpx_import, tcx_import, fit_import, manual, strava_archive).' },
        missingHrOnly: { type: 'boolean', description: 'When true, return only runs missing average heart rate.' },
        keyword: { type: 'string', description: 'Case-insensitive match against title or notes.' },
        limit: { type: 'integer', description: 'Max rows to return (default 20, max 100).' },
        offset: { type: 'integer', description: 'Pagination offset (default 0).' },
      },
    },
  },
  {
    name: 'get_activity_detail',
    category: 'read',
    description:
      'Fetches full details for one specific run including per-km splits/laps, GAP, HR, cadence, RPE, shoe, linked workout, notes, and computed rTSS/TRIMP.',
    parameters: {
      type: 'object',
      properties: {
        activityId: { type: 'string', description: 'ID of the activity record.' },
      },
      required: ['activityId'],
    },
  },
  {
    name: 'get_fitness_and_prs',
    category: 'read',
    description:
      'Returns the Banister CTL/ATL/TSB curve (28/42/90 days), ALL historical PR records across 5K/10K/HM/FM, and calibrated race finish forecasts.',
    parameters: {
      type: 'object',
      properties: {
        days: { type: 'integer', description: 'Lookback window in days (28, 42, or 90; default 42).' },
      },
    },
  },
  {
    name: 'get_training_plans',
    category: 'read',
    description:
      'Returns all stored training plans, or full workout details for one plan and optional weekNumber.',
    parameters: {
      type: 'object',
      properties: {
        planId: { type: 'string', description: 'Optional specific plan ID (defaults to active plan when weekNumber is passed).' },
        weekNumber: { type: 'integer', description: 'Optional week number to inspect all workouts and A/B variants.' },
      },
    },
  },
  {
    name: 'get_shoes_and_settings',
    category: 'read',
    description:
      'Reads all running shoes (active & retired with mileage/lifespan), current app settings (skin, icon, locale, units, coaching/voice/smoothing toggles), cloud sync status, and pending AI proposals.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'simulate_week_load',
    category: 'read',
    description:
      'Forward-simulates a target training week by combining completed actual runs with remaining planned workouts (expanding VDOT zones & RepeatBlocks) to project total km, load, and Monday-morning post-week CTL/ATL/TSB. Supports optional scaleFactor and skipWorkoutIds for what-if volume cuts.',
    parameters: {
      type: 'object',
      properties: {
        planId: { type: 'string', description: 'Optional training plan ID (defaults to active plan).' },
        weekNumber: { type: 'integer', description: 'Optional week number to simulate (defaults to current week).' },
        scaleFactor: { type: 'number', description: 'Optional scaling multiplier (0.3..1.25) applied to remaining uncompleted workouts.' },
        skipWorkoutIds: {
          type: 'array',
          description: 'Optional workout IDs to simulate skipping.',
          items: { type: 'string' },
        },
      },
    },
  },
  {
    name: 'get_coach_memory',
    category: 'read',
    description:
      'Reads the persistent Coach Memory dossier (synthesized runner summary and categorized long-term facts/preferences/injuries).',
    parameters: { type: 'object', properties: {} },
  },

  // ---- WRITE & RECALCULATE TOOLS (10) ----
  {
    name: 'update_coach_memory',
    category: 'write',
    description:
      'Persists durable personal knowledge about the runner (goals, preferences, injuries, lifestyle, shoe notes, or organized personal data summary) into long-term Coach Memory. NEVER store universal sports-science formulas, CTL/ATL/TSB/ACWR definitions, or textbook zone tables here.',
    parameters: {
      type: 'object',
      properties: {
        runnerSummary: { type: 'string', description: 'Updated concise overall dossier summary of the runner.' },
        upsertEntries: {
          type: 'array',
          description: 'Facts/insights to add or update.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              category: {
                type: 'string',
                enum: ['goal', 'preference', 'injury', 'lifestyle', 'insight', 'data_summary'],
              },
              content: { type: 'string' },
            },
            required: ['category', 'content'],
          },
        },
        removeEntryIds: {
          type: 'array',
          description: 'Memory entry IDs to delete.',
          items: { type: 'string' },
        },
        markOrganized: {
          type: 'boolean',
          description: 'Set true when completing a full data organization pass.',
        },
      },
    },
  },
  {
    name: 'recalculate_metrics',
    category: 'write',
    description:
      'Triggers full recalculation across ALL stored data: activity GAP/rTSS/TRIMP using current HR/VDOT anchors, 90-day Banister CTL/ATL/TSB curve, shoe cumulative mileage, GPS best-effort PR rescan, and optional VDOT calibration.',
    parameters: {
      type: 'object',
      properties: {
        forceActivityLoad: { type: 'boolean', description: 'Force-recompute GAP/rTSS/TRIMP on every run (default true).' },
        recomputeFitnessCurve: { type: 'boolean', description: 'Rebuild 90-day CTL/ATL/TSB curve (default true).' },
        recomputeShoes: { type: 'boolean', description: 'Rebuild cumulative mileage on every shoe (default true).' },
        rescanPrs: { type: 'boolean', description: 'Rescan GPS trackpoints for new PRs (default true).' },
        calibrateVdot: { type: 'boolean', description: 'Calibrate profile VDOT & threshold pace to realistic effective VDOT (or targetVdot).' },
        targetVdot: { type: 'number', description: 'Optional explicit VDOT target when calibrateVdot is true.' },
      },
    },
  },
  {
    name: 'update_athlete_profile',
    category: 'write',
    description:
      'Updates athlete profile fields (displayName, gender, birthYear, heightCm, weightKg, bio, fitnessVdot, thresholdPaceSecPerKm, maxHr, restingHr, allowOsAiDirectWrite). Automatically syncs threshold pace when VDOT changes.',
    parameters: {
      type: 'object',
      properties: {
        displayName: { type: 'string' },
        gender: { type: 'string', enum: ['male', 'female', 'other'] },
        birthYear: { type: 'integer' },
        heightCm: { type: 'number' },
        weightKg: { type: 'number' },
        bio: { type: 'string' },
        fitnessVdot: { type: 'number' },
        thresholdPaceSecPerKm: { type: 'integer' },
        maxHr: { type: 'integer' },
        restingHr: { type: 'integer' },
        allowOsAiDirectWrite: { type: 'boolean' },
      },
    },
  },
  {
    name: 'log_or_update_activity',
    category: 'write',
    description:
      'Logs a new manual/treadmill run or updates/calibrates an existing activity (title, distance, duration, HR, cadence, RPE, shoe, linked workout, notes). Recomputes shoe mileage and fitness automatically.',
    parameters: {
      type: 'object',
      properties: {
        activityId: { type: 'string', description: 'Provide to update an existing run; omit to log a new run.' },
        title: { type: 'string' },
        startedAt: { type: 'string', description: 'ISO-8601 timestamp or YYYY-MM-DD.' },
        distanceKm: { type: 'number' },
        durationSec: { type: 'integer' },
        avgHr: { type: 'integer' },
        maxHr: { type: 'integer' },
        avgCadenceSpm: { type: 'integer' },
        rpe: { type: 'integer', description: 'Rating of perceived exertion 1..10.' },
        shoeId: { type: 'string' },
        shoeName: { type: 'string', description: 'Optional shoe name lookup if shoeId is omitted.' },
        plannedWorkoutId: { type: 'string' },
        notes: { type: 'string' },
        source: { type: 'string', enum: ['manual', 'treadmill', 'phone_gps'] },
      },
    },
  },
  {
    name: 'manage_pr',
    category: 'write',
    description: 'Creates, updates, or deletes a personal record (5K/10K/HM/FM).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['upsert', 'delete'] },
        prId: { type: 'string' },
        distanceCategory: { type: 'string', enum: ['5K', '10K', 'HM', 'FM'] },
        durationSec: { type: 'integer' },
        achievedAt: { type: 'string', description: 'YYYY-MM-DD or ISO-8601 timestamp.' },
        raceName: { type: 'string' },
        source: { type: 'string', enum: ['manual_race', 'manual_training', 'gps_auto', 'imported_gpx'] },
      },
      required: ['action'],
    },
  },
  {
    name: 'manage_shoe',
    category: 'write',
    description:
      'Creates, updates, retires, unretires, locks, or unlocks a running shoe in the gear rotation. Locked shoes (mileageLocked=true) hold an authoritative mileage checkpoint thru mileageBaselineDate — ALWAYS obtain explicit user confirmation before changing mileage or unlocking a locked shoe.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'update', 'retire', 'unretire', 'lock_mileage', 'unlock_mileage'],
        },
        shoeId: { type: 'string' },
        name: { type: 'string' },
        brand: { type: 'string' },
        initialDistanceKm: { type: 'number', description: 'Baseline distance in km (requires user confirmation when shoe is locked).' },
        totalDistanceKm: { type: 'number', description: 'Authoritative cumulative distance in km for lock_mileage checkpoint.' },
        mileageBaselineDate: { type: 'string', description: 'Inclusive YYYY-MM-DD baseline cutoff date; only runs strictly after this date add on top.' },
        mileageBaselineRuns: { type: 'integer', description: 'Authoritative run count up to and including mileageBaselineDate.' },
        maxDistanceKm: { type: 'number' },
        defaultForTypes: { type: 'array', items: { type: 'string' } },
      },
      required: ['action'],
    },
  },
  {
    name: 'update_workout',
    category: 'write',
    description:
      'Toggles a planned workout between Plan A/B, updates its completion status (planned/completed/skipped), or switches the active training plan.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['toggle_variant', 'set_status', 'set_active_plan'] },
        planId: { type: 'string' },
        workoutId: { type: 'string' },
        variant: { type: 'string', enum: ['A', 'B'] },
        status: { type: 'string', enum: ['planned', 'completed', 'skipped', 'modified'] },
      },
      required: ['action'],
    },
  },
  {
    name: 'apply_plan_patch',
    category: 'write',
    description:
      'Stages an OpenRunnerPatchV1 adjustment to the training plan (reschedule, swap_variant, scale_week_volume, replace_workout, set_status) as a pending Proposal in the Proposals inbox with an interactive Diff card. Call get_training_plans first to get real workoutIds. For replace_workout, omitted fields inherit from the existing workout.',
    parameters: {
      type: 'object',
      properties: {
        planId: { type: 'string', description: 'Optional target planId; defaults to active plan.' },
        rationale: { type: 'string', description: 'Short explanation of the adjustment (<= 500 chars).' },
        operations: {
          type: 'array',
          items: { type: 'object' },
          description:
            'Array of patch operations. Exact schemas:\n' +
            '- reschedule: {"op":"reschedule","workoutId":"w01_d2","newDate":"YYYY-MM-DD"}\n' +
            '- swap_variant: {"op":"swap_variant","workoutId":"w01_d2","variant":"A"|"B"}\n' +
            '- scale_week_volume: {"op":"scale_week_volume","weekNumber":1,"scaleFactor":0.8} (0.3..1.25)\n' +
            '- replace_workout: {"op":"replace_workout","workoutId":"w01_d2","replacement":{"type":"easy","primary":{"title":"...","summary":"...","steps":[...]}}}\n' +
            '- set_status: {"op":"set_status","workoutId":"w01_d2","status":"planned"|"skipped"|"completed"|"modified"}',
        },
        applyImmediately: {
          type: 'boolean',
          description:
            'Stage as a pending Proposal in the Proposals inbox for user approval (default false), or set true ONLY when the user explicitly asked to apply immediately without review.',
        },
      },
      required: ['rationale', 'operations'],
    },
  },
  {
    name: 'create_or_activate_plan',
    category: 'write',
    description: 'Validates, saves, and optionally activates a full OpenRunnerPlanV1 JSON training plan.',
    parameters: {
      type: 'object',
      properties: {
        planJson: { type: 'string', description: 'Valid OpenRunnerPlanV1 JSON string.' },
        setActive: { type: 'boolean', description: 'Whether to activate this plan immediately (default true).' },
      },
      required: ['planJson'],
    },
  },
  {
    name: 'resolve_pending_proposal',
    category: 'write',
    description: 'Approves (applies) or rejects a pending proposal in the AI Proposals inbox.',
    parameters: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        decision: { type: 'string', enum: ['applied', 'rejected'] },
      },
      required: ['proposalId', 'decision'],
    },
  },

  // ---- APP SETTINGS, SYNC & NAVIGATION CONTROL (3) ----
  {
    name: 'update_app_settings',
    category: 'control',
    description:
      'Updates any user-accessible app preference: language, units, visual skin (10 skins), app icon (r6/r5/t4/t4d), carry mode (auto/rear_pocket/armband/handheld), auto-pause, GAP alerts, voice coaching, haptics, keep screen on, pace smoothing, rounding step, alert timing, voice rate/pitch, and cloud auto-sync.',
    parameters: {
      type: 'object',
      properties: {
        locale: { type: 'string', enum: ['zh-CN', 'en'] },
        unitSystem: { type: 'string', enum: ['metric', 'imperial'] },
        skinId: { type: 'string', enum: ['swiss', 'volt', 'chrono', 'aero', 'alpine', 'zine', 'nordic', 'heritage', 'titanium', 'ekiden'] },
        appIcon: { type: 'string', enum: ['r6', 'r5', 't4', 't4d'] },
        autoPause: { type: 'boolean' },
        useGapAlerts: { type: 'boolean' },
        voiceEnabled: { type: 'boolean' },
        hapticsEnabled: { type: 'boolean' },
        keepScreenOn: { type: 'boolean' },
        paceSmoothingProfile: { type: 'string', enum: ['steady', 'balanced', 'responsive'] },
        carryMode: { type: 'string', enum: ['auto', 'rear_pocket', 'armband', 'handheld'] },
        paceDisplayRoundingSec: { type: 'integer', enum: ['1', '5'] },
        outOfZoneDurationSec: { type: 'integer' },
        alertCooldownSec: { type: 'integer' },
        voiceRate: { type: 'number' },
        voicePitch: { type: 'number' },
        autoSyncEnabled: { type: 'boolean' },
      },
    },
  },
  {
    name: 'trigger_cloud_sync',
    category: 'control',
    description: 'Triggers an immediate bidirectional cloud sync with the configured self-hosted openRunner hub.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'navigate_or_start_workout',
    category: 'control',
    description:
      'Navigates to any tab, opens an activity detail modal, starts a planned workout, or launches a custom free-run target on the Run screen.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open_tab', 'open_activity', 'start_planned_workout', 'start_free_run'] },
        tab: { type: 'string', enum: ['plan', 'stats', 'run', 'ai', 'settings'] },
        activityId: { type: 'string' },
        workoutId: { type: 'string' },
        freeRunTitle: { type: 'string' },
        freeRunDistanceKm: { type: 'number' },
        freeRunPaceSecPerKm: { type: 'integer' },
      },
      required: ['action'],
    },
  },

  // ---- GUARDED DESTRUCTIVE ACTIONS (1) ----
  {
    name: 'request_destructive_action',
    category: 'destructive',
    description:
      'Stages a confirmation card for destructive actions (delete an activity, reset all local data, or restore pre-sync rollback backup). Never deletes silently.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['delete_activity', 'reset_all_data', 'restore_sync_rollback'] },
        activityId: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['action', 'reason'],
    },
  },
] as const;

function cleanSchemaForProvider(
  params: AgentToolDefinition['parameters'],
  uppercaseTypes = false,
): Record<string, unknown> {
  const convertType = (t: string) => (uppercaseTypes ? t.toUpperCase() : t);
  const mapProp = (prop: AgentToolParameterProperty): Record<string, unknown> => {
    const out: Record<string, unknown> = {
      type: convertType(prop.type),
      ...(prop.description ? { description: prop.description } : {}),
    };
    if (prop.enum) out.enum = [...prop.enum];
    if (prop.items) {
      out.items =
        typeof prop.items === 'object' && prop.items !== null && 'type' in prop.items
          ? mapProp(prop.items as unknown as AgentToolParameterProperty)
          : prop.items;
    }
    if (prop.properties) {
      out.properties = Object.fromEntries(
        Object.entries(prop.properties).map(([k, v]) => [k, mapProp(v)]),
      );
    }
    if (prop.required) out.required = [...prop.required];
    return out;
  };
  return {
    type: convertType('object'),
    properties: Object.fromEntries(
      Object.entries(params.properties).map(([k, v]) => [k, mapProp(v)]),
    ),
    ...(params.required && params.required.length > 0 ? { required: [...params.required] } : {}),
  };
}

export function formatToolsForOpenAi(
  tools: readonly AgentToolDefinition[] = OPENRUNNER_AGENT_TOOLS,
): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: cleanSchemaForProvider(tool.parameters, false),
    },
  }));
}

export function formatToolsForAnthropic(
  tools: readonly AgentToolDefinition[] = OPENRUNNER_AGENT_TOOLS,
): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: cleanSchemaForProvider(tool.parameters, false),
  }));
}

export function formatToolsForGemini(
  tools: readonly AgentToolDefinition[] = OPENRUNNER_AGENT_TOOLS,
): Array<Record<string, unknown>> {
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: cleanSchemaForProvider(tool.parameters, true),
      })),
    },
  ];
}

/**
 * Compact prompt-guided tool calling specification for local LLMs
 * (e.g. llama-server / Qwen4 Strata) when native `tools` API is unavailable.
 */
export function buildPromptToolsInstructions(
  tools: readonly AgentToolDefinition[] = OPENRUNNER_AGENT_TOOLS,
  locale: Locale = 'zh-CN',
): string {
  const isZh = locale === 'zh-CN';
  const catalog = tools
    .map((t) => {
      const req = t.parameters.required?.length ? ` required=[${t.parameters.required.join(',')}]` : '';
      const keys = Object.keys(t.parameters.properties).join(', ');
      return `- ${t.name}(${keys})${req}: ${t.description}`;
    })
    .join('\n');

  return [
    '## Tool Calling Protocol (Fallback Mode)',
    isZh
      ? '如需查询全量数据、重算指标、更新记忆或执行任何 App 操作，请输出一个或多个 `<tool_call>` JSON 标签，然后等待系统返回工具结果后再给出最终答复。'
      : 'To query full data, recalculate metrics, update memory, or control the app, emit one or more `<tool_call>` JSON tags and wait for tool results before writing your final reply.',
    'Exact format:',
    '<tool_call>{"name": "tool_name", "arguments": {...}}</tool_call>',
    'Available tools:',
    catalog,
  ].join('\n');
}

function tryParseToolCallJson(rawJson: string, idx: number): AgentToolCall | null {
  try {
    const cleaned = rawJson.trim().replace(/,\s*([}\]])/g, '$1');
    const parsed = JSON.parse(cleaned) as {
      id?: string;
      name?: string;
      arguments?: unknown;
      args?: unknown;
    };
    if (!parsed || typeof parsed.name !== 'string' || !parsed.name.trim()) {
      return null;
    }
    const rawArgs = parsed.arguments ?? parsed.args ?? {};
    const argsObj =
      typeof rawArgs === 'string'
        ? (JSON.parse(rawArgs) as Record<string, unknown>)
        : rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};
    return {
      id: typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id : `ptc-${Date.now()}-${idx}`,
      name: parsed.name.trim(),
      arguments: argsObj,
    };
  } catch {
    return null;
  }
}

/**
 * Extracts `<tool_call>{...}</tool_call>` and fenced ```` ```tool_call ... ``` ````
 * blocks from model text output. Resilient to malformed JSON fragments.
 */
export function extractPromptToolCalls(text: string): AgentToolCall[] {
  if (!text) return [];
  const calls: AgentToolCall[] = [];
  let idx = 0;

  const xmlRe = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
  let match: RegExpExecArray | null;
  while ((match = xmlRe.exec(text)) !== null) {
    idx += 1;
    const parsed = tryParseToolCallJson(match[1] ?? '', idx);
    if (parsed) calls.push(parsed);
  }

  const fenceRe = /```(?:tool_call|toolcall)\s*\r?\n?([\s\S]*?)```/gi;
  while ((match = fenceRe.exec(text)) !== null) {
    idx += 1;
    const parsed = tryParseToolCallJson(match[1] ?? '', idx);
    if (parsed) calls.push(parsed);
  }

  return calls;
}

/**
 * Strips `<tool_call>...</tool_call>` and fenced `tool_call` blocks from visible prose.
 */
export function stripToolCallMarkup(text: string): string {
  if (!text) return '';
  return text
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .replace(/```(?:tool_call|toolcall)\s*\r?\n?[\s\S]*?```/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
