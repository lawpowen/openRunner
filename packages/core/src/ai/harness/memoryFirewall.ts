import type { CoachMemory, CoachMemoryCategory } from '../../types';

export interface MemoryFirewallDecision {
  allowed: boolean;
  code?: 'generic_science_formula' | 'generic_zone_definition' | 'generic_model_textbook';
  reason?: string;
}

export interface MemoryUpsertCandidate {
  id?: string;
  category: CoachMemoryCategory;
  content: string;
}

export interface MemoryBatchFilterResult {
  accepted: MemoryUpsertCandidate[];
  rejected: Array<{
    entry: MemoryUpsertCandidate;
    code: NonNullable<MemoryFirewallDecision['code']>;
    reason: string;
  }>;
}

const GENERIC_FORMULA_PATTERNS: ReadonlyArray<{
  code: NonNullable<MemoryFirewallDecision['code']>;
  re: RegExp;
  reason: string;
}> = [
  {
    code: 'generic_science_formula',
    re: /\btsb\s*=\s*(?:prev\w*\s*)?(?:ctl|atl)\s*[-−–]\s*(?:prev\w*\s*)?(?:ctl|atl)/i,
    reason: 'General TSB formula belongs in read-only sports science rules, not runner memory.',
  },
  {
    code: 'generic_science_formula',
    re: /\bacwr\s*=\s*atl\s*\/\s*ctl/i,
    reason: 'General ACWR formula belongs in read-only sports science rules, not runner memory.',
  },
  {
    code: 'generic_science_formula',
    re: /\b(?:ctl|chronic\s+training\s+load)\s*(?:=|is|是|为|等于|代表)\s*(?:the\s+)?42\s*(?:d|day|days|天)/i,
    reason: 'General CTL 42-day EMA definition belongs in read-only rules, not runner memory.',
  },
  {
    code: 'generic_science_formula',
    re: /\b(?:atl|acute\s+training\s+load)\s*(?:=|is|是|为|等于|代表)\s*(?:the\s+)?7\s*(?:d|day|days|天)/i,
    reason: 'General ATL 7-day EMA definition belongs in read-only rules, not runner memory.',
  },
  {
    code: 'generic_science_formula',
    re: /\b(?:rtss|trimp)\s*(?:=|公式|formula)\s*/i,
    reason: 'General rTSS/TRIMP formulas belong in read-only sports science rules, not runner memory.',
  },
  {
    code: 'generic_zone_definition',
    re: /acwr[^。.\n]{0,20}0\.8\s*[-~～—–]\s*1\.3|0\.8\s*[-~～—–]\s*1\.3[^。.\n]{0,20}(?:安全|sweet\s*spot|甜点)/i,
    reason: 'Universal ACWR sweet-spot definition must not be stored in personal Coach Memory.',
  },
  {
    code: 'generic_zone_definition',
    re: /\btsb\b[^。.\n]{0,24}(?:\+\s*5\s*[-~～—–]\s*\+?\s*15|\+\s*15\s*[-~～—–]\s*\+?\s*30)[^。.\n]{0,24}(?:进步区|巅峰区|过度训练|optimal|build|peak|overreach)/i,
    reason: 'Universal TSB band definitions must not be stored in personal Coach Memory.',
  },
  {
    code: 'generic_model_textbook',
    re: /\bbanister\b[^。.\n]{0,40}(?:model|模型|formula|公式|equation|响应|脉冲)/i,
    reason: 'Textbook Banister model definitions must not be stored in personal Coach Memory.',
  },
  {
    code: 'generic_model_textbook',
    re: /(?:模型权重|固化知识|系统提示词|知识卡|system\s*prompt|knowledge\s*card)/i,
    reason: 'Internal AI/system statements must not be stored in personal Coach Memory.',
  },
];

// Personal runner anchors that indicate real athlete-specific facts rather than textbook theory
const PERSONAL_METRIC_ANCHOR_RE =
  /(?:静息心率|最大心率|rhr|max\s*hr|目标|赛|半马|全马|5k|10k|破\s*\d|打篮球|羽毛球|健身|练腿|深蹲|跟腱|小腿|膝|足底|伤|酸|疼|跑鞋|特步|asics|361|nike|顶脚|鞋带|偏好|习惯|每周|周[一二三四五六日天]|晨跑|夜跑|跑步机|实测|当前\s*vdot|my\s+(?:rhr|resting\s+hr|max\s+hr|vdot|goal|knee|calf|achilles|shoe)|injury|basketball|badminton)/i;

/**
 * Claim-level firewall preventing universal sports-science formulas or definitions
 * from polluting long-term personal Coach Memory, even when prefixed with "我知道..." / "记住：...".
 */
export function inspectMemoryWriteEntry(entry: {
  category: CoachMemoryCategory;
  content: string;
}): MemoryFirewallDecision {
  const normalized = entry.content
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) {
    return { allowed: true };
  }

  for (const rule of GENERIC_FORMULA_PATTERNS) {
    if (rule.re.test(normalized)) {
      // Even if a textbook formula mentions a generic word like "vdot" or "rhr",
      // block explicit universal formula definitions unless it's strictly a personal metric log.
      const isPurePersonalHrOrVdot =
        /^(?:我|用户|跑者|runner|athlete|my)?[^。.\n]{0,12}(?:实测|当前|目前|average|resting|max|vdot)/i.test(
          normalized,
        ) && !/=\s*(?:prev|ctl|atl|42|7)/i.test(normalized);
      if (!isPurePersonalHrOrVdot) {
        return {
          allowed: false,
          code: rule.code,
          reason: rule.reason,
        };
      }
    }
  }

  // Catch disguised textbook insight notes describing general CTL/ATL/TSB sign rules
  if (
    entry.category === 'insight' &&
    /\b(?:ctl|atl|tsb|acwr)\b/i.test(normalized) &&
    /(?:正值|负值|公式|定义|区间|标准|原则|法则|definition|formula|means|always|positive\s+tsb|negative\s+tsb)/i.test(
      normalized,
    ) &&
    !PERSONAL_METRIC_ANCHOR_RE.test(normalized)
  ) {
    return {
      allowed: false,
      code: 'generic_zone_definition',
      reason:
        'General PMC/TSB interpretation rules are already enforced by the app and must not be saved as personal insights.',
    };
  }

  return { allowed: true };
}

/**
 * Filters a batch of `update_coach_memory` upsert entries so valid personal facts
 * are saved while universal formula-pollution items are rejected cleanly.
 */
export function filterMemoryUpsertBatch(
  entries: ReadonlyArray<MemoryUpsertCandidate>,
): MemoryBatchFilterResult {
  const accepted: MemoryUpsertCandidate[] = [];
  const rejected: MemoryBatchFilterResult['rejected'] = [];

  for (const entry of entries) {
    const decision = inspectMemoryWriteEntry(entry);
    if (decision.allowed) {
      accepted.push(entry);
    } else {
      rejected.push({
        entry,
        code: decision.code ?? 'generic_science_formula',
        reason:
          decision.reason ??
          'Rejected universal sports-science theory from personal Coach Memory.',
      });
    }
  }

  return { accepted, rejected };
}

/**
 * Non-destructively strips legacy or synced formula-pollution entries when
 * assembling the Coach System Prompt. Never mutates persisted SQLite or `syncMerge.ts`.
 */
export function sanitizeCoachMemoryForPrompt(
  memory?: CoachMemory,
): CoachMemory | undefined {
  if (!memory) return undefined;
  const cleanEntries = (memory.entries ?? []).filter(
    (entry) => inspectMemoryWriteEntry(entry).allowed,
  );
  return {
    ...memory,
    entries: cleanEntries,
  };
}
