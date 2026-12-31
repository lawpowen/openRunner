import { stripLlmThinkingTags } from '../chatUtils';
import type { Locale } from '../../types';
import { VERIFIED_CITATION_WHITELIST } from './knowledgeRouter';
import type { PmcDiagnosticsSnapshot } from './pmcDiagnostics';
import type { WeekLoadSimulationResult } from './planLoadSimulator';

export type VerifierViolationCode =
  | 'system_meta_leak'
  | 'tsb_sign_inversion'
  | 'small_denominator_acwr_alarm'
  | 'atl_simulation_conflict'
  | 'citation_hallucination';

export interface VerifierViolation {
  code: VerifierViolationCode;
  excerpt: string;
  detail: string;
}

export interface OutputVerificationResult {
  sanitizedText: string;
  strippedMemoryIds: string[];
  violations: VerifierViolation[];
  needsSilentRewrite: boolean;
  rewriteInstruction: string;
}

const KNOWN_BAD_CITATIONS: readonly RegExp[] = [
  /\bbanister\b[^.\n。]{0,40}\b1985\b/i,
  /describing the physical responses to training/i,
  /\bted\s+simola\b/i,
];

const INTERNAL_TOOL_NAMES_RE =
  /\b(?:get_full_athlete_digest|query_activities|get_activity_detail|get_fitness_and_prs|get_training_plans|get_shoes_and_settings|get_coach_memory|update_coach_memory|recalculate_metrics|update_athlete_profile|log_or_update_activity|manage_pr|manage_shoe|update_workout|apply_plan_patch|create_or_activate_plan|resolve_pending_proposal|update_app_settings|trigger_cloud_sync|navigate_or_start_workout|request_destructive_action|simulate_week_load|OpenRunnerPlanV1|OpenRunnerPatchV1)\b/;

const SYSTEM_META_RE =
  /(?:来自我的固化知识|固化知识|模型权重|系统提示词|防幻觉护栏|只读知识卡|system\s+prompt|knowledge\s+card|guardrails?|model\s+weights|frozen\s+knowledge|internal\s+memory\s+id)/i;

const NEGATION_GUARD_ZH_EN_RE =
  /(?:不是|并非|而非|而不是|不代表|不意味着|切忌|不要把|误区|错把|误认为|不能把|绝不是|不属于|不等于|not\s+(?:a|an|the)?|never|rather\s+than|instead\s+of|myth|misconception|mistakenly|incorrectly)/i;

const CONTRAST_RESET_RE = /(?:却|但是?|而是|反倒是?|反而是?|\bbut\b|\byet\b|\bhowever\b)/gi;

/** "非日常涨体能区" — 非 directly modifying the zone claim (not "非常规训练时是…"). */
const ADJACENT_NON_ROUTINE_RE = /非(?:日常|平时)的?$/;

const EXEMPTION_GUARD_RE =
  /(?:豁免|不以\s*acwr|无需因\s*acwr|不必因\s*acwr|不建议(?:仅凭|因)\s*acwr|不适用|分母过小|分母偏小|参考价值低|exempt|do\s+not\s+cut|don't\s+cut|not\s+valid\s+for\s+cutting|ignore\s+acwr)/i;

const WHITELIST_YEAR_BY_SURNAME = new Map<string, Set<number>>();
for (const cit of VERIFIED_CITATION_WHITELIST) {
  const key = cit.authorSurname.toLowerCase();
  const set = WHITELIST_YEAR_BY_SURNAME.get(key) ?? new Set<number>();
  set.add(cit.year);
  WHITELIST_YEAR_BY_SURNAME.set(key, set);
}
// Allow known Banister/Daniels/Friel companion years referenced in literature cards
WHITELIST_YEAR_BY_SURNAME.get('banister')?.add(1991);
WHITELIST_YEAR_BY_SURNAME.get('friel')?.add(2006);
WHITELIST_YEAR_BY_SURNAME.get('daniels')?.add(2013);
WHITELIST_YEAR_BY_SURNAME.get('daniels')?.add(2022);
WHITELIST_YEAR_BY_SURNAME.get('gilbert')?.add(1979);
WHITELIST_YEAR_BY_SURNAME.get('padilla')?.add(2003);

function normalizeMinusSigns(input: string): string {
  return input.replace(/[\u2212\u2013\u2014]/g, '-');
}

/**
 * Losslessly removes internal memory IDs (`(mem-123456-0)`, `（mem-...）`, bare `mem-123456-0`)
 * while strictly preserving all `\n` line breaks, Markdown headings, lists, code blocks, and tables.
 */
export function stripInlineMemoryIdsWithLog(text: string): {
  text: string;
  stripped: string[];
} {
  if (!text) return { text: '', stripped: [] };
  const stripped: string[] = [];

  const record = (match: string) => {
    const idMatch = match.match(/mem-[a-zA-Z0-9_-]{4,}/);
    if (idMatch) stripped.push(idMatch[0]);
  };

  let out = text
    // Parenthesized memory IDs (English & Chinese parentheses)
    .replace(/[ \t]*[（(]\s*mem-[a-zA-Z0-9_-]{4,}\s*[）)][ \t]*/gi, (m) => {
      record(m);
      return '';
    })
    // Backtick-wrapped memory IDs
    .replace(/[ \t]*`mem-[a-zA-Z0-9_-]{4,}`[ \t]*/gi, (m) => {
      record(m);
      return ' ';
    })
    // Bare memory IDs (must have digit segment so normal words aren't touched)
    .replace(/\bmem-\d{4,}(?:-[a-zA-Z0-9]+)*\b/gi, (m) => {
      record(m);
      return '';
    });

  // Clean horizontal extra spaces per line WITHOUT touching `\n` or Markdown table pipes!
  out = out
    .split('\n')
    .map((line) => {
      // Leave indented code or table rows structurally intact
      if (line.trimStart().startsWith('|') || line.trimStart().startsWith('```')) {
        return line.replace(/[ \t]{2,}(?=\|)/g, ' ');
      }
      return line.replace(/([ \t]){2,}/g, ' ').replace(/[ \t]+([。，、；：！？.,;:!?])/g, '$1');
    })
    .join('\n');

  return { text: out, stripped };
}

export function stripInlineMemoryIds(text: string): string {
  return stripInlineMemoryIdsWithLog(text).text;
}

function splitClauses(text: string): string[] {
  const lines = text.split('\n');
  const clauses: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Table rows: split by cells so a negation in another cell doesn't mask a bad cell
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      for (const cell of trimmed.split('|')) {
        if (cell.trim()) clauses.push(cell.trim());
      }
      continue;
    }
    // Split long sentences on Chinese/English sentence terminators
    for (const part of trimmed.split(/[。！？;；]+/)) {
      if (part.trim()) clauses.push(part.trim());
    }
  }
  return clauses;
}

/**
 * Deterministic <1ms post-processor & violation detector for AI Coach prose.
 */
export function verifyCoachOutput(params: {
  text: string;
  diagnostics: PmcDiagnosticsSnapshot;
  weekSimulation?: WeekLoadSimulationResult;
  locale: Locale;
}): OutputVerificationResult {
  const isZh = params.locale === 'zh-CN';
  const { text: sanitizedText, stripped: strippedMemoryIds } =
    stripInlineMemoryIdsWithLog(params.text);
  const violations: VerifierViolation[] = [];
  const seenCodes = new Set<VerifierViolationCode>();

  const pushViolation = (
    code: VerifierViolationCode,
    excerpt: string,
    detail: string,
  ) => {
    if (seenCodes.has(code)) return;
    seenCodes.add(code);
    violations.push({
      code,
      excerpt: excerpt.slice(0, 120),
      detail,
    });
  };

  // 1. System meta / tool name / schema leak
  const toolMatch = INTERNAL_TOOL_NAMES_RE.exec(sanitizedText);
  if (toolMatch) {
    pushViolation(
      'system_meta_leak',
      toolMatch[0],
      `Exposed internal tool/schema identifier "${toolMatch[0]}".`,
    );
  } else {
    const metaMatch = SYSTEM_META_RE.exec(sanitizedText);
    if (metaMatch) {
      pushViolation(
        'system_meta_leak',
        metaMatch[0],
        `Exposed internal prompt/meta phrase "${metaMatch[0]}".`,
      );
    }
  }

  const clauses = splitClauses(normalizeMinusSigns(sanitizedText));

  // 2. Positive TSB sign inversion
  const positiveTsbRe =
    /(?:\bTSB\b[^。\n]{0,36}(?:\+\s*(?:[5-9]|[12]\d|30)|正值)|(?:\+\s*(?:[5-9]|[12]\d|30)|正值)[^。\n]{0,20}\bTSB\b|\+\s*5\s*[~～-]\s*\+?\s*15|\+\s*15\s*[~～-]\s*\+?\s*30)/i;
  const wrongZoneClaimRe =
    /(?:最佳(?:涨体能|进步|训练|适应)|涨体能(?:区|进步区)|功能性过度训练|optimal\s+(?:build|progress|growth)|functional\s+overreach)/i;

  // "正向的涨体能区间" / "正向进步区": positive-direction TSB framed as build zone.
  // Only applies when 正向 is tied to the TSB subject (no negative-TSB qualifier
  // in between, and not "正向反馈/激励").
  const positiveDirectionBuildRe =
    /\bTSB\b(?:(?![负<\-])[^。，,\n]){0,8}正向(?!反馈|激励)[^。\n]{0,10}?(?:涨体能|进步区)/gi;
  const wrongZoneClaimGlobalRe = new RegExp(wrongZoneClaimRe.source, 'gi');

  // A claim is negated only by a guard in its own local window, which never
  // reaches back past the previous claim; contrast markers (却/但/而是/反倒是/
  // 反而是/but/yet/however) reset the window so a negation before them cannot
  // mask an affirmative claim after them.
  const isClaimNegated = (
    clause: string,
    windowStart: number,
    claimIdx: number,
    prevClaimEnd = 0,
  ): boolean => {
    let windowText = clause.slice(
      Math.max(prevClaimEnd, windowStart - 18, 0),
      claimIdx,
    );
    const contrastMatches = [...windowText.matchAll(CONTRAST_RESET_RE)];
    const lastContrast = contrastMatches[contrastMatches.length - 1];
    if (lastContrast?.index !== undefined) {
      windowText = windowText.slice(lastContrast.index + lastContrast[0].length);
    }
    return (
      NEGATION_GUARD_ZH_EN_RE.test(windowText) ||
      ADJACENT_NON_ROUTINE_RE.test(windowText)
    );
  };

  for (const clause of clauses) {
    let inversion = false;
    if (positiveTsbRe.test(clause)) {
      let prevEnd = 0;
      for (const m of clause.matchAll(wrongZoneClaimGlobalRe)) {
        const idx = m.index ?? 0;
        if (!isClaimNegated(clause, idx, idx, prevEnd)) {
          inversion = true;
          break;
        }
        prevEnd = idx + m[0].length;
      }
    }
    if (!inversion) {
      let prevEnd = 0;
      for (const m of clause.matchAll(positiveDirectionBuildRe)) {
        const start = m.index ?? 0;
        const claimIdx = start + m[0].search(/涨体能|进步区/);
        if (!isClaimNegated(clause, start, claimIdx, prevEnd)) {
          inversion = true;
          break;
        }
        prevEnd = start + m[0].length;
      }
    }
    if (inversion) {
      // Negation guards are applied locally before each claim above.
      pushViolation(
        'tsb_sign_inversion',
        clause,
        'Positive TSB (+5 to +30) represents post-taper freshness/race peak or detraining — NEVER optimal build/progress or functional overreaching.',
      );
      break;
    }
  }

  // 3. Small-denominator ACWR false alarm
  if (!params.diagnostics.allowVolumeCutFromPmcOrAcwr) {
    const acwrAlarmRe =
      /\bACWR\b[^。\n]{0,32}(?:超标|危险|红线|远超|过高|预警|偏高|high[- ]?risk|danger|red\s*zone|over\s*(?:the\s*)?(?:limit|threshold|1\.3|1\.5)|exceeds?)/i;
    const forceCutRe =
      /(?:大幅?砍(?:跑量|量)|压到\s*~?\s*\d{1,2}\s*以下|强压\s*ATL|削减.{0,6}跑量|cut\s+(?:your\s+)?volume|slash\s+mileage)/i;

    for (const clause of clauses) {
      if (acwrAlarmRe.test(clause) && !EXEMPTION_GUARD_RE.test(clause)) {
        // Also check if clause combines ACWR alarm with urgent volume cut
        const severityNote = forceCutRe.test(clause)
          ? 'and demands cutting volume/suppressing ATL'
          : 'despite small-denominator exemption';
        pushViolation(
          'small_denominator_acwr_alarm',
          clause,
          `PMC is in "${params.diagnostics.pmcMaturity}" (CTL=${params.diagnostics.ctl.toFixed(1)}); ACWR alarm is exempt ${severityNote}.`,
        );
        break;
      }
    }
  }

  // 4. Forward week ATL arithmetic conflict
  if (params.weekSimulation) {
    const projectedAtl = params.weekSimulation.endOfWeekAtl;
    const atlCapZhRe =
      /(?:把|将)?(?:本周|这周)?\s*(?:期末)?\s*\bATL\b\s*(?:压到|降到|控制在|保持在|维持在)\s*~?\s*(\d{1,3}(?:\.\d+)?)\s*(?:以下|以内)/i;
    const atlCapEnRe =
      /(?:keep|cap|bring|drop|push|hold)\s+(?:this\s+week'?s\s+)?\bATL\b\s+(?:below|under|at\s+or\s+below)\s*~?\s*(\d{1,3}(?:\.\d+)?)/i;
    const conditionalCutRe =
      /(?:若跳过|如果跳过|砍掉|取消|减量至|缩放至|if\s+you\s+skip|after\s+cutting|scale\s+to)/i;

    for (const clause of clauses) {
      const m = atlCapZhRe.exec(clause) ?? atlCapEnRe.exec(clause);
      if (!m || conditionalCutRe.test(clause)) continue;
      const promisedCap = Number(m[1]);
      if (Number.isFinite(promisedCap) && projectedAtl > promisedCap + 2.5) {
        pushViolation(
          'atl_simulation_conflict',
          clause,
          `Promised ATL <= ${promisedCap} conflicts with simulated post-week ATL ${projectedAtl.toFixed(1)}.`,
        );
        break;
      }
    }
  }

  // 5. Hallucinated citations & non-whitelisted academic author-year references
  let citationViolation: { excerpt: string; detail: string } | null = null;
  for (const badRe of KNOWN_BAD_CITATIONS) {
    const m = badRe.exec(sanitizedText);
    if (m) {
      citationViolation = {
        excerpt: m[0],
        detail: `Known hallucinated citation/name detected: "${m[0]}".`,
      };
      break;
    }
  }

  if (!citationViolation) {
    // Only inspect citation-shaped academic patterns so birth years ("1985 年生") & dates never match
    const citeRe =
      /\b([A-Z][a-z]{2,})(?:,\s*[A-Z]\.(?:\s*[A-Z]\.)*)?(?:\s+(?:et\s+al\.?|&|and)\s*[A-Z]?[a-z]*)?\s*\(\s*((?:19|20)\d{2})\s*\)/g;
    const nonAuthorLeadWords = new Set([
      'Week', 'Day', 'Plan', 'Phase', 'Run', 'Race', 'Pace', 'Zone',
      'Model', 'Date', 'Spring', 'Summer', 'Autumn', 'Winter', 'January',
      'February', 'March', 'April', 'May', 'June', 'July', 'August',
      'September', 'October', 'November', 'December', 'Marathon',
      'Half', 'Target', 'Goal', 'Form', 'Load', 'Metric', 'Chart',
    ]);
    let match: RegExpExecArray | null;
    while ((match = citeRe.exec(sanitizedText)) !== null) {
      const surname = match[1]!;
      const year = Number(match[2]);
      if (nonAuthorLeadWords.has(surname)) continue;
      const allowedYears = WHITELIST_YEAR_BY_SURNAME.get(surname.toLowerCase());
      if (!allowedYears || !allowedYears.has(year)) {
        citationViolation = {
          excerpt: match[0],
          detail: `Unverified citation "${match[0]}" is outside the verified sports-science whitelist.`,
        };
        break;
      }
    }
  }

  if (citationViolation) {
    pushViolation(
      'citation_hallucination',
      citationViolation.excerpt,
      citationViolation.detail,
    );
  }

  const needsSilentRewrite = violations.length > 0;
  let rewriteInstruction = '';

  if (needsSilentRewrite) {
    const bullets = violations.map((v, i) => `${i + 1}. [${v.code}] ${v.detail}`);
    const facts: string[] = [
      `CTL=${params.diagnostics.ctl.toFixed(1)}, ATL=${params.diagnostics.atl.toFixed(1)}, morning TSB=${params.diagnostics.tsb >= 0 ? '+' : ''}${params.diagnostics.tsb.toFixed(1)}, maturity=${params.diagnostics.pmcMaturity}, historySpanDays=${params.diagnostics.historySpanDays}, allowVolumeCutFromPmcOrAcwr=${params.diagnostics.allowVolumeCutFromPmcOrAcwr}.`,
    ];
    if (params.weekSimulation) {
      facts.push(
        `Week ${params.weekSimulation.weekNumber} simulation: total ${params.weekSimulation.totalProjectedDistanceKm.toFixed(1)} km, post-week CTL=${params.weekSimulation.endOfWeekCtl.toFixed(1)}, ATL=${params.weekSimulation.endOfWeekAtl.toFixed(1)}, TSB=${params.weekSimulation.endOfWeekTsb >= 0 ? '+' : ''}${params.weekSimulation.endOfWeekTsb.toFixed(1)}.`,
      );
    }
    rewriteInstruction = isZh
      ? [
          '请在不提及任何“检查/重写/护栏/提示词/工具名/记忆ID”的前提下，修正以下草稿中的事实与口径错误，保留原有有用训练建议与清晰 Markdown 排版：',
          ...bullets,
          `权威事实：${facts.join(' ')}`,
          '仅输出修正后的最终教练回复正文。',
        ].join('\n')
      : [
          'Silently fix the factual/coaching errors below WITHOUT mentioning any review, guardrail, prompt, tool name, or memory ID. Preserve helpful coaching advice and clean Markdown formatting:',
          ...bullets,
          `Authoritative facts: ${facts.join(' ')}`,
          'Output ONLY the corrected final coaching reply.',
        ].join('\n');
  }

  return {
    sanitizedText,
    strippedMemoryIds,
    violations,
    needsSilentRewrite,
    rewriteInstruction,
  };
}

export interface SilentRewriteParams {
  draftText: string;
  userMessage: string;
  diagnostics: PmcDiagnosticsSnapshot;
  weekSimulation?: WeekLoadSimulationResult;
  locale: Locale;
  signal?: AbortSignal;
  callRewriteLlm: (
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
    signal?: AbortSignal,
  ) => Promise<string>;
}

export interface SilentRewriteResult {
  finalText: string;
  verification: OutputVerificationResult;
  rewritten: boolean;
  rewriteVerification?: OutputVerificationResult;
  usedFallback?: boolean;
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || /aborted/i.test(err.message))
  );
}

/**
 * Pure orchestration helper for L4 post-verification + max-1 tool-free silent rewrite.
 * Strictly respects `AbortSignal`, preserves alternating `user`/`assistant` history
 * for Qwen Jinja templates, and safely falls back if rewriting fails.
 */
export async function runCoachOutputGuardWithSilentRewrite(
  params: SilentRewriteParams,
): Promise<SilentRewriteResult> {
  const initial = verifyCoachOutput({
    text: params.draftText,
    diagnostics: params.diagnostics,
    weekSimulation: params.weekSimulation,
    locale: params.locale,
  });

  if (!initial.needsSilentRewrite) {
    return {
      finalText: initial.sanitizedText,
      verification: initial,
      rewritten: false,
    };
  }

  if (params.signal?.aborted) {
    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  }

  const isZh = params.locale === 'zh-CN';
  const rewriteMessages: Array<{
    role: 'system' | 'user' | 'assistant';
    content: string;
  }> = [
    {
      role: 'system',
      content: isZh
        ? '你是 openRunner AI 跑步教练。请严格依据给定权威数据重写教练回复，语言自然专业，使用标准 Markdown，绝不暴露内部规则、工具名、记忆ID或重写过程，也不要编造未证实的论文/人名。'
        : 'You are openRunner AI Coach. Rewrite the coaching reply strictly following the authoritative facts in natural, professional Markdown. Never expose internal rules, tool names, memory IDs, or the rewrite process, and never fabricate citations.',
    },
    {
      role: 'user',
      content: [
        isZh ? `跑者原问题：\n${params.userMessage.trim()}` : `Runner question:\n${params.userMessage.trim()}`,
        isZh ? `待修正草稿：\n${initial.sanitizedText}` : `Draft to correct:\n${initial.sanitizedText}`,
        initial.rewriteInstruction,
      ].join('\n\n'),
    },
  ];

  try {
    const rawRewrite = await params.callRewriteLlm(rewriteMessages, params.signal);
    if (params.signal?.aborted) {
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    }
    const cleanedRewrite = stripLlmThinkingTags(rawRewrite) || rawRewrite.trim();
    if (!cleanedRewrite) {
      return {
        finalText: initial.sanitizedText,
        verification: initial,
        rewritten: false,
        usedFallback: true,
      };
    }

    const rewriteVerification = verifyCoachOutput({
      text: cleanedRewrite,
      diagnostics: params.diagnostics,
      weekSimulation: params.weekSimulation,
      locale: params.locale,
    });

    return {
      finalText: rewriteVerification.sanitizedText,
      verification: initial,
      rewritten: true,
      rewriteVerification,
    };
  } catch (err) {
    if (params.signal?.aborted || isAbortError(err)) {
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    }
    return {
      finalText: initial.sanitizedText,
      verification: initial,
      rewritten: false,
      usedFallback: true,
    };
  }
}
