export interface ChatHistoryInputItem {
  role: 'user' | 'assistant';
  text: string;
  isError?: boolean;
  cardSummary?: string;
}

export interface LlmChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Strips `<think>...</think>` reasoning blocks emitted by local reasoning models
 * (e.g. Qwen3/Qwen4 on llama-server). Also handles leading whitespace, multiple
 * blocks, and truncated/unclosed `<think>` tags when `max_tokens` is reached.
 */
export function stripLlmThinkingTags(raw: string): string {
  if (!raw) return '';

  // Remove all closed <think>...</think> blocks anywhere in the string.
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');

  // Handle unclosed <think> or stray closing </think> tags.
  if (/<think>/i.test(cleaned)) {
    const lastClose = cleaned.toLowerCase().lastIndexOf('</think>');
    if (lastClose !== -1) {
      cleaned = cleaned.slice(lastClose + '</think>'.length);
    } else {
      cleaned = cleaned.replace(/<think>[\s\S]*$/i, '');
    }
  } else if (/<\/think>/i.test(cleaned)) {
    const lastClose = cleaned.toLowerCase().lastIndexOf('</think>');
    cleaned = cleaned.slice(lastClose + '</think>'.length);
  }

  // Collapse 3+ consecutive newlines down to a clean paragraph break.
  cleaned = cleaned.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return cleaned;
}

/**
 * Normalizes prior chat items for strict OpenAI-compatible Jinja chat templates
 * (such as Qwen3/Qwen4 on llama-server):
 *  - Filters out error bubbles
 *  - Summarizes card-only assistant turns so context isn't lost
 *  - Drops leading assistant messages
 *  - Merges consecutive same-role messages so roles strictly alternate
 */
export function normalizeChatHistoryForLlm(
  items: readonly ChatHistoryInputItem[],
  maxMessages = 10,
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const prepared: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  for (const item of items) {
    if (item.isError) continue;
    const trimmed = item.text.trim();
    const content = trimmed || (item.cardSummary?.trim() ? `[${item.cardSummary.trim()}]` : '');
    if (!content) continue;
    prepared.push({ role: item.role, content });
  }

  const sliced = maxMessages > 0 ? prepared.slice(-maxMessages) : [];

  // Merge consecutive same-role turns first, then ensure we start on a `user` turn.
  const merged: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const msg of sliced) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === msg.role) {
      prev.content = `${prev.content}\n\n${msg.content}`;
    } else {
      merged.push({ role: msg.role, content: msg.content });
    }
  }

  while (merged.length > 0 && merged[0]!.role !== 'user') {
    merged.shift();
  }

  return merged;
}

/**
 * Builds `[system, ...alternatingHistory, user]` guaranteed to never contain
 * adjacent `user`/`user` or `assistant`/`assistant` messages and always ending
 * on a single `user` turn.
 */
export function buildAlternatingLlmMessages(
  systemPrompt: string,
  priorItems: readonly ChatHistoryInputItem[],
  currentUserText: string,
  maxMessages = 10,
): LlmChatMessage[] {
  const history = normalizeChatHistoryForLlm(priorItems, maxMessages);
  const currentTrimmed = currentUserText.trim();

  if (currentTrimmed) {
    const last = history[history.length - 1];
    if (last && last.role === 'user') {
      last.content = `${last.content}\n\n${currentTrimmed}`;
    } else {
      history.push({ role: 'user', content: currentTrimmed });
    }
  }

  return [
    { role: 'system', content: systemPrompt },
    ...history,
  ];
}

const STAGE1_INTENT_RE =
  /(generate|build|create|design|make)\b.*\b(plan|schedule|blueprint)|2-stage|two-stage|(生成|制定|做一份|帮我排|重新排).*(计划|课表)|两阶段/i;

const CONFIRM_FIRST_RE =
  /先.*(确认|问|聊|沟通|了解)|ask me|confirm.*first|discuss.*first/i;

const CONCRETE_PLAN_GOAL_RE =
  /(?:5\s*k|10\s*k|5\s*公里|10\s*公里|半马|半程马拉松|全马|马拉松|half\s*marathon|full\s*marathon|\bmarathon\b|\bhalf\b|\bhm\b|\bfm\b|减脂|有氧|基础|提速|\d{1,2}\s*-?\s*(?:周|weeks?))/i;

const PATCH_VOLUME_RE =
  /(本周|这周|下周|第\d+周|this week|next week|week\s*\d+).*(减量|降量|缩减|加量|reduce|cut|scale)|(-\s*\d{1,2}%|减量\s*\d{1,2}%|降量\s*\d{1,2}%|reduce.*\d{1,2}%)/i;

const PATCH_SWAP_RE =
  /(切换|换成|改为|切到|swap|switch).*(B\s*方案|方案\s*B|备选|Plan\s*B|跑步机|treadmill)/i;

const PATCH_RESCHEDULE_SKIP_RE =
  /(跳过|取消|改期|挪到|调整到|移到|skip|reschedule|move).*(周[一二三四五六日天]|星期[一二三四五六日天]|今天|明天|后天|训练|课表|workout|session|mon|tue|wed|thu|fri|sat|sun)/i;

/**
 * Classifies an AI Coach chat message into:
 * - `'stage1'`: Two-stage full plan generation
 * - `'patch'`: Surgical JSON plan mutation (`OpenRunnerPatchV1`)
 * - `'general'`: Normal multi-turn conversational coaching (preserves full history)
 */
export function classifyCoachChatIntent(
  rawText: string,
  hasActivePlan: boolean,
  forcedMode?: 'stage1' | 'patch' | 'auto',
): 'stage1' | 'patch' | 'general' {
  if (forcedMode === 'stage1') {
    return 'stage1';
  }
  if (forcedMode === 'patch') {
    return hasActivePlan ? 'patch' : 'general';
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return 'general';
  }

  // If the user explicitly asks to discuss/confirm details first, keep the turn
  // conversational so the AI Coach interviews them instead of jumping to Stage 1.
  if (CONFIRM_FIRST_RE.test(trimmed)) {
    return 'general';
  }

  // Only auto-route to Stage 1 when concrete goal parameters (distance/race,
  // focus goal, or explicit week count) are supplied in the message.
  if (STAGE1_INTENT_RE.test(trimmed) && CONCRETE_PLAN_GOAL_RE.test(trimmed)) {
    return 'stage1';
  }

  if (
    hasActivePlan &&
    (PATCH_VOLUME_RE.test(trimmed) ||
      PATCH_SWAP_RE.test(trimmed) ||
      PATCH_RESCHEDULE_SKIP_RE.test(trimmed))
  ) {
    return 'patch';
  }

  return 'general';
}
