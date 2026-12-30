import type { Locale } from '../types';

export interface ContextMessageLike {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt?: string;
  isError?: boolean;
  toolSummaries?: string[];
  cardSummary?: string;
}

export interface ContextBudgetReport {
  systemTokens: number;
  memoryTokens: number;
  summaryTokens: number;
  historyTokens: number;
  totalTokens: number;
  recommendedLimit: number;
  needsCompaction: boolean;
  totalMessages: number;
  summarizedMessages: number;
  activeRecentMessages: number;
}

/**
 * Bilingual token estimator (CJK chars ≈ 1.5 tokens, ASCII/Latin ≈ 0.28 tokens/char).
 */
export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1;
    } else {
      otherCount += 1;
    }
  }
  return Math.max(1, Math.ceil(cjkCount * 1.5 + otherCount * 0.28));
}

function summarizeMessageLine(msg: ContextMessageLike): string {
  const who = msg.role === 'user' ? 'User' : 'Coach';
  const raw = msg.text.replace(/\s+/g, ' ').trim();
  const base = raw
    ? raw.length > 160
      ? `${raw.slice(0, 157)}...`
      : raw
    : msg.cardSummary
      ? `[${msg.cardSummary}]`
      : '';
  const toolPart =
    msg.toolSummaries && msg.toolSummaries.length > 0
      ? ` {tools: ${msg.toolSummaries.slice(0, 4).join('; ')}}`
      : '';
  if (!base && !toolPart) return '';
  const dateTag = msg.createdAt ? `[${msg.createdAt.slice(5, 10)}] ` : '';
  return `- ${dateTag}${who}: ${base}${toolPart}`;
}

/**
 * Deterministically compacts older chat turns into a bounded rolling bullet summary
 * preserving dates, numbers, user requests, tool outcomes, and key conclusions.
 */
export function compactChatHistoryDeterministically(
  messages: readonly ContextMessageLike[],
  existingSummary?: string,
  maxChars = 1800,
): string {
  const lines: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (line: string) => {
    const normalized = line.trim();
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    lines.push(normalized);
  };

  if (existingSummary?.trim()) {
    for (const rawLine of existingSummary.split('\n')) {
      pushUnique(rawLine);
    }
  }

  for (const msg of messages) {
    if (msg.isError) continue;
    const bullet = summarizeMessageLine(msg);
    if (bullet) pushUnique(bullet);
  }

  // Keep the most recent summary lines if we exceed maxChars.
  let joined = lines.join('\n');
  while (joined.length > maxChars && lines.length > 1) {
    lines.shift();
    joined = lines.join('\n');
  }
  if (joined.length > maxChars) {
    joined = `${joined.slice(0, Math.max(0, maxChars - 3))}...`;
  }
  return joined;
}

/**
 * Builds an optional LLM-assisted rolling compaction prompt for live providers.
 */
export function buildCompactionSummaryPrompt(
  existingSummary: string | undefined,
  messagesToCompact: readonly ContextMessageLike[],
  locale: Locale,
): string {
  const isZh = locale === 'zh-CN';
  const transcript = messagesToCompact
    .filter((m) => !m.isError)
    .map((m) => {
      const toolNote =
        m.toolSummaries && m.toolSummaries.length > 0
          ? ` [Tools: ${m.toolSummaries.join('; ')}]`
          : '';
      return `${m.role === 'user' ? 'User' : 'Coach'}: ${m.text.trim()}${toolNote}`;
    })
    .join('\n');

  return [
    `Compress the running-coach conversation below into concise bullet notes in ${
      isZh ? 'Simplified Chinese' : 'English'
    } (max 350 words).`,
    'Preserve ONLY durable facts: runner goals, injuries/fatigue, dates, distances, paces, HR/VDOT values, decisions made, and tools executed.',
    existingSummary?.trim() ? `\nExisting summary:\n${existingSummary.trim()}` : '',
    `\nNew turns to fold in:\n${transcript}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export interface ContextWindowSelection {
  shouldCompact: boolean;
  toCompact: ContextMessageLike[];
  recentMessages: ContextMessageLike[];
  nextSummarizedCount: number;
}

/**
 * Splits chat history into compactable older messages and active recent turns.
 * Triggers compaction when uncompacted messages exceed `keepRecentCount + 4`
 * (default 10) OR estimated recent history tokens exceed `tokenTrigger` (default 3600).
 */
export function selectContextWindow(params: {
  messages: readonly ContextMessageLike[];
  existingSummary?: string;
  summarizedCount?: number;
  keepRecentCount?: number;
  tokenTrigger?: number;
}): ContextWindowSelection {
  const {
    messages,
    summarizedCount = 0,
    keepRecentCount = 6,
    tokenTrigger = 3600,
  } = params;

  const valid = messages.filter((m) => !m.isError);
  const safeSummarized = Math.max(0, Math.min(summarizedCount, valid.length));
  const uncompacted = valid.slice(safeSummarized);

  const uncompactedTokens = uncompacted.reduce(
    (sum, m) =>
      sum +
      estimateTokenCount(m.text) +
      estimateTokenCount(m.cardSummary ?? '') +
      estimateTokenCount((m.toolSummaries ?? []).join(' ')),
    0,
  );

  const tooManyMessages = uncompacted.length > keepRecentCount + 4;
  const tooManyTokens = uncompacted.length > keepRecentCount && uncompactedTokens > tokenTrigger;

  if (tooManyMessages || tooManyTokens) {
    const cutIdx = Math.max(0, valid.length - keepRecentCount);
    return {
      shouldCompact: true,
      toCompact: valid.slice(safeSummarized, cutIdx),
      recentMessages: valid.slice(cutIdx),
      nextSummarizedCount: cutIdx,
    };
  }

  return {
    shouldCompact: false,
    toCompact: [],
    recentMessages: uncompacted,
    nextSummarizedCount: safeSummarized,
  };
}

export function buildContextBudgetReport(params: {
  systemText: string;
  memoryText: string;
  summaryText?: string;
  messages: readonly ContextMessageLike[];
  summarizedCount?: number;
  keepRecentCount?: number;
  recommendedLimit?: number;
  tokenTrigger?: number;
}): ContextBudgetReport {
  const {
    systemText,
    memoryText,
    summaryText = '',
    messages,
    summarizedCount = 0,
    keepRecentCount = 6,
    recommendedLimit = 12000,
    tokenTrigger = 3600,
  } = params;

  const valid = messages.filter((m) => !m.isError);
  const selection = selectContextWindow({
    messages: valid,
    existingSummary: summaryText,
    summarizedCount,
    keepRecentCount,
    tokenTrigger,
  });

  const systemTokens = estimateTokenCount(systemText);
  const memoryTokens = estimateTokenCount(memoryText);
  const summaryTokens = estimateTokenCount(summaryText);
  const historyTokens = selection.recentMessages.reduce(
    (sum, m) =>
      sum +
      estimateTokenCount(m.text) +
      estimateTokenCount(m.cardSummary ?? '') +
      estimateTokenCount((m.toolSummaries ?? []).join(' ')),
    0,
  );
  const totalTokens = systemTokens + memoryTokens + summaryTokens + historyTokens;

  return {
    systemTokens,
    memoryTokens,
    summaryTokens,
    historyTokens,
    totalTokens,
    recommendedLimit,
    needsCompaction: selection.shouldCompact || totalTokens > recommendedLimit * 0.78,
    totalMessages: valid.length,
    summarizedMessages: selection.nextSummarizedCount,
    activeRecentMessages: selection.recentMessages.length,
  };
}
