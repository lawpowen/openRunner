import { Platform } from 'react-native';
import * as Speech from 'expo-speech';
import * as Haptics from 'expo-haptics';
import type { Locale, UnitSystem } from '@openrunner/core';
import { translate } from '../i18n';

export interface AudioCoachConfig {
  locale: Locale;
  /** Optional override so voice cues & auditions can speak Chinese or English independently of UI locale. */
  voiceLocale?: Locale;
  voiceEnabled: boolean;
  hapticsEnabled: boolean;
  voiceIdentifier?: string;
  voiceLanguage?: string;
  rate: number;
  pitch: number;
  volume: number;
}

function isChineseLangTag(lang: string): boolean {
  const lower = lang.toLowerCase();
  return lower.startsWith('zh') || lower.startsWith('cmn') || lower.startsWith('yue');
}

export function inferLocaleFromVoice(
  voiceLanguage?: string,
  voiceIdentifier?: string,
  fallback: Locale = 'zh-CN',
): Locale {
  const lang = (voiceLanguage ?? '').toLowerCase();
  if (isChineseLangTag(lang)) return 'zh-CN';
  if (lang.startsWith('en')) return 'en';
  const id = (voiceIdentifier ?? '').toLowerCase();
  if (
    /(?:^|[-_\s])(zh|cmn|yue)(?:[-_\s]|$)|chinese|mandarin|cantonese|普通话|中文|xiaoxiao|yunxi|yunyang|huihui|yaoyao|kangkang|tingting|sinji|meijia/.test(
      id,
    )
  ) {
    return 'zh-CN';
  }
  if (/(?:^|[-_\s])en(?:[-_\s]|$)|english/.test(id)) {
    return 'en';
  }
  return fallback;
}

export interface VoiceTimbrePreset {
  id: string;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
  rate: number;
  pitch: number;
}

export const VOICE_TIMBRE_PRESETS: readonly VoiceTimbrePreset[] = [
  {
    id: 'balanced',
    nameZh: '标准自然',
    nameEn: 'Balanced',
    descZh: '清晰平稳 · 默认',
    descEn: 'Clear & steady',
    rate: 1.0,
    pitch: 1.0,
  },
  {
    id: 'bright',
    nameZh: '清脆活力',
    nameEn: 'Crisp Bright',
    descZh: '音色明亮 · 节奏提神',
    descEn: 'Higher tone · Energetic',
    rate: 1.06,
    pitch: 1.18,
  },
  {
    id: 'calm',
    nameZh: '沉稳教练',
    nameEn: 'Calm Coach',
    descZh: '低沉稳重 · 长距离不吵',
    descEn: 'Lower tone · Steady',
    rate: 0.96,
    pitch: 0.84,
  },
  {
    id: 'brisk',
    nameZh: '轻快竞速',
    nameEn: 'Brisk Pacer',
    descZh: '干脆利落 · 间歇报时',
    descEn: 'Faster cadence · Intervals',
    rate: 1.15,
    pitch: 1.05,
  },
  {
    id: 'gentle',
    nameZh: '柔和慢跑',
    nameEn: 'Warm Gentle',
    descZh: '舒缓放松 · 恢复跑',
    descEn: 'Relaxed · Recovery runs',
    rate: 0.92,
    pitch: 0.94,
  },
] as const;

export interface SystemTtsVoice {
  identifier: string;
  name: string;
  language: string;
  isOffline: boolean;
  regionLabel?: string;
  gender?: 'female' | 'male';
}

const KNOWN_ANDROID_VOICE_MAP: Readonly<
  Record<
    string,
    { zh: string; en: string; regionZh?: string; regionEn?: string; gender?: 'female' | 'male' }
  >
> = {
  // Mandarin China (Google TTS)
  'cmn-cn-x-ccc': { zh: '普通话女声 1', en: 'Mandarin Female 1', gender: 'female' },
  'zh-cn-x-ccc': { zh: '普通话女声 1', en: 'Mandarin Female 1', gender: 'female' },
  'cmn-cn-x-ssa': { zh: '普通话女声 2', en: 'Mandarin Female 2', gender: 'female' },
  'zh-cn-x-ssa': { zh: '普通话女声 2', en: 'Mandarin Female 2', gender: 'female' },
  'cmn-cn-x-ccd': { zh: '普通话男声 1', en: 'Mandarin Male 1', gender: 'male' },
  'zh-cn-x-ccd': { zh: '普通话男声 1', en: 'Mandarin Male 1', gender: 'male' },
  'cmn-cn-x-cce': { zh: '普通话男声 2', en: 'Mandarin Male 2', gender: 'male' },
  'zh-cn-x-cce': { zh: '普通话男声 2', en: 'Mandarin Male 2', gender: 'male' },
  // Mandarin Taiwan
  'cmn-tw-x-ctc': { zh: '国语女声', en: 'Taiwan Female', regionZh: '台湾', regionEn: 'TW', gender: 'female' },
  'cmn-tw-x-ctd': { zh: '国语男声 1', en: 'Taiwan Male 1', regionZh: '台湾', regionEn: 'TW', gender: 'male' },
  'cmn-tw-x-cte': { zh: '国语男声 2', en: 'Taiwan Male 2', regionZh: '台湾', regionEn: 'TW', gender: 'male' },
  // Cantonese Hong Kong
  'yue-hk-x-jar': { zh: '粤语女声', en: 'Cantonese Female', regionZh: '粤语', regionEn: 'HK', gender: 'female' },
  'yue-hk-x-yuc': { zh: '粤语女声 1', en: 'Cantonese Female 1', regionZh: '粤语', regionEn: 'HK', gender: 'female' },
  'yue-hk-x-yue': { zh: '粤语女声 2', en: 'Cantonese Female 2', regionZh: '粤语', regionEn: 'HK', gender: 'female' },
  'yue-hk-x-yud': { zh: '粤语男声 1', en: 'Cantonese Male 1', regionZh: '粤语', regionEn: 'HK', gender: 'male' },
  'yue-hk-x-yuf': { zh: '粤语男声 2', en: 'Cantonese Male 2', regionZh: '粤语', regionEn: 'HK', gender: 'male' },
  // English US
  'en-us-x-sfg': { zh: '美式女声', en: 'US Female', regionZh: '美式', regionEn: 'US', gender: 'female' },
  'en-us-x-iog': { zh: '美式女声 2', en: 'US Female 2', regionZh: '美式', regionEn: 'US', gender: 'female' },
  'en-us-x-tpf': { zh: '美式女声 3', en: 'US Female 3', regionZh: '美式', regionEn: 'US', gender: 'female' },
  'en-us-x-iol': { zh: '美式男声 1', en: 'US Male 1', regionZh: '美式', regionEn: 'US', gender: 'male' },
  'en-us-x-iom': { zh: '美式男声 2', en: 'US Male 2', regionZh: '美式', regionEn: 'US', gender: 'male' },
  'en-us-x-tpd': { zh: '美式男声 3', en: 'US Male 3', regionZh: '美式', regionEn: 'US', gender: 'male' },
};

const KNOWN_CHINESE_FRIENDLY_NAMES: ReadonlyArray<
  [RegExp, { zh: string; regionZh?: string; regionEn?: string; gender?: 'female' | 'male' }]
> = [
  [/xiaoxiao/i, { zh: '晓晓', gender: 'female' }],
  [/xiaoyi/i, { zh: '晓伊', gender: 'female' }],
  [/huihui/i, { zh: '慧慧', gender: 'female' }],
  [/yaoyao/i, { zh: '瑶瑶', gender: 'female' }],
  [/tingting/i, { zh: '婷婷', gender: 'female' }],
  [/yunxi/i, { zh: '云希', gender: 'male' }],
  [/yunyang/i, { zh: '云扬', gender: 'male' }],
  [/kangkang/i, { zh: '康康', gender: 'male' }],
  [/yunjian/i, { zh: '云健', gender: 'male' }],
  [/yunxia/i, { zh: '云夏', gender: 'male' }],
  [/hsiaochen/i, { zh: '晓臻', regionZh: '台湾', regionEn: 'TW', gender: 'female' }],
  [/hsiaoyu/i, { zh: '晓雨', regionZh: '台湾', regionEn: 'TW', gender: 'female' }],
  [/yunjhe/i, { zh: '云哲', regionZh: '台湾', regionEn: 'TW', gender: 'male' }],
  [/meijia/i, { zh: '美佳', regionZh: '台湾', regionEn: 'TW', gender: 'female' }],
  [/sinji/i, { zh: '善怡', regionZh: '粤语', regionEn: 'HK', gender: 'female' }],
  [/hiujin/i, { zh: '晓曼', regionZh: '粤语', regionEn: 'HK', gender: 'female' }],
  [/hiugaa/i, { zh: '晓佳', regionZh: '粤语', regionEn: 'HK', gender: 'female' }],
  [/wanlung/i, { zh: '云龙', regionZh: '粤语', regionEn: 'HK', gender: 'male' }],
];

function detectRegionLabel(lang: string, targetLocale: Locale): string | undefined {
  const lower = lang.toLowerCase();
  if (lower.includes('tw') || lower.includes('hant-tw')) {
    return targetLocale === 'zh-CN' ? '台湾' : 'TW';
  }
  if (lower.includes('hk') || lower.startsWith('yue')) {
    return targetLocale === 'zh-CN' ? '粤语' : 'HK';
  }
  if (lower.includes('en-gb') || lower.includes('en_gb')) {
    return targetLocale === 'zh-CN' ? '英式' : 'UK';
  }
  if (lower.includes('en-au') || lower.includes('en_au')) {
    return targetLocale === 'zh-CN' ? '澳式' : 'AU';
  }
  if (lower.includes('en-us') || lower.includes('en_us')) {
    return targetLocale === 'zh-CN' ? '美式' : 'US';
  }
  return undefined;
}

function parseFriendlySystemVoice(
  rawName: string,
  identifier: string,
  language: string,
  targetLocale: Locale,
  indexInGroup: number,
): SystemTtsVoice {
  const combinedLower = `${identifier} ${rawName}`.toLowerCase();
  const isOffline = !(
    combinedLower.includes('network') ||
    combinedLower.includes('online') ||
    combinedLower.includes('cloud')
  );
  const isZhTarget = targetLocale === 'zh-CN';
  const regionFallback = detectRegionLabel(language, targetLocale);

  // 1. Check verified Android Google TTS base key (e.g. cmn-cn-x-ccc-local / en-us-x-sfg#female_2-local)
  const androidMatch = combinedLower.match(/((?:zh|cmn|yue|en)[-_][a-z]{2}[-_]x[-_][a-z0-9]+)/);
  if (androidMatch) {
    const baseKey = androidMatch[1]!.replace(/_/g, '-');
    const mapped = KNOWN_ANDROID_VOICE_MAP[baseKey];
    const hashGender: 'female' | 'male' | undefined = combinedLower.includes('#female')
      ? 'female'
      : combinedLower.includes('#male')
        ? 'male'
        : undefined;
    if (mapped) {
      return {
        identifier,
        name: isZhTarget ? mapped.zh : mapped.en,
        language,
        isOffline,
        regionLabel: isZhTarget ? mapped.regionZh : mapped.regionEn,
        gender: hashGender ?? mapped.gender,
      };
    }

    const genderLabel =
      hashGender === 'female'
        ? isZhTarget
          ? '女声'
          : 'Female'
        : hashGender === 'male'
          ? isZhTarget
            ? '男声'
            : 'Male'
          : isZhTarget
            ? '声音'
            : 'Voice';
    const prefix =
      regionFallback === '台湾'
        ? '国语'
        : regionFallback === '粤语'
          ? '粤语'
          : isZhTarget
            ? '普通话'
            : regionFallback ?? 'English';
    return {
      identifier,
      name: `${prefix}${isZhTarget ? '' : ' '}${genderLabel} ${indexInGroup}`,
      language,
      isOffline,
      regionLabel: regionFallback,
      gender: hashGender,
    };
  }

  // 2. Check known Microsoft / Apple Chinese names
  for (const [pattern, info] of KNOWN_CHINESE_FRIENDLY_NAMES) {
    if (pattern.test(rawName) || pattern.test(identifier)) {
      return {
        identifier,
        name: isZhTarget ? info.zh : rawName.replace(/^(Microsoft|Apple|Google)\s+/i, '').replace(/\s*(Online\s*)?\(Natural\)/gi, '').split(/\s+-\s+/)[0]!.trim(),
        language,
        isOffline,
        regionLabel: (isZhTarget ? info.regionZh : info.regionEn) ?? regionFallback,
        gender: info.gender,
      };
    }
  }

  // 3. Clean noisy vendor / locale suffixes for all other voices
  const cleanedRaw = (rawName || '')
    .replace(/^(Microsoft|Google|Apple)\s+/i, '')
    .replace(/\s*\(Enhanced\)|\s*\(Compact\)|\s*\(Premium\)/gi, '')
    .replace(/\s*Online\s*\(Natural\)/gi, '')
    .replace(/\s*-\s*(Chinese|English|Mandarin|Cantonese).*$/i, '')
    .replace(/\s*[（(](中国大陆|臺灣|台灣|台湾|香港|澳門|澳门|United States|United Kingdom|China|Taiwan|Hong Kong|Australia|Mainland)[^）)]*[）)]/gi, '')
    .trim();
  const cleaned =
    isZhTarget && cleanedRaw === '國語'
      ? '国语'
      : isZhTarget && cleanedRaw === '粵語'
        ? '粤语'
        : cleanedRaw;

  const fallbackName =
    cleaned && !/^((zh|cmn|yue|en)[-_][a-z]{2})/i.test(cleaned)
      ? cleaned
      : isZhTarget
        ? `中文声音 ${indexInGroup}`
        : `Voice ${indexInGroup}`;

  return {
    identifier,
    name: fallbackName,
    language,
    isOffline,
    regionLabel: regionFallback,
  };
}

export async function listAvailableSystemVoices(targetLocale: Locale): Promise<SystemTtsVoice[]> {
  const wantZh = targetLocale === 'zh-CN';
  const matchesTarget = (lang: string) =>
    wantZh ? isChineseLangTag(lang) : lang.toLowerCase().startsWith('en');

  const isPrimaryRegion = (lang: string) => {
    const l = lang.toLowerCase();
    if (wantZh) {
      return l.startsWith('zh-cn') || l.startsWith('zh_cn') || l.startsWith('cmn-cn') || l.startsWith('zh-hans');
    }
    return l.startsWith('en-us') || l.startsWith('en_us');
  };

  if (Platform.OS === 'web') {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return [];
    }
    const readWebVoices = () => window.speechSynthesis.getVoices() ?? [];
    let raw = readWebVoices();
    if (raw.length === 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 350);
        try {
          window.speechSynthesis.onvoiceschanged = () => {
            clearTimeout(timer);
            resolve();
          };
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
      raw = readWebVoices();
    }

    const filtered = raw
      .filter((v) => v.lang && matchesTarget(v.lang))
      .map((v) => ({
        identifier: v.voiceURI || v.name,
        rawName: v.name,
        language: v.lang,
        isOffline: v.localService !== false,
      }));

    filtered.sort((a, b) => {
      const aOff = a.isOffline ? 0 : 1;
      const bOff = b.isOffline ? 0 : 1;
      if (aOff !== bOff) return aOff - bOff;
      const aPri = isPrimaryRegion(a.language) ? 0 : 1;
      const bPri = isPrimaryRegion(b.language) ? 0 : 1;
      if (aPri !== bPri) return aPri - bPri;
      return a.rawName.localeCompare(b.rawName);
    });

    const seenNames = new Set<string>();
    const results: SystemTtsVoice[] = [];
    let counter = 0;
    for (const v of filtered) {
      counter += 1;
      const parsed = parseFriendlySystemVoice(v.rawName, v.identifier, v.language, targetLocale, counter);
      parsed.isOffline = v.isOffline;
      const dedupKey = `${parsed.name}|${parsed.regionLabel ?? ''}|${parsed.isOffline ? 'local' : 'cloud'}`;
      if (seenNames.has(dedupKey)) continue;
      seenNames.add(dedupKey);
      results.push(parsed);
      if (results.length >= 16) break;
    }
    return results;
  }

  try {
    const voices = await Speech.getAvailableVoicesAsync();
    const seen = new Set<string>();
    const rawFiltered: Array<{ identifier: string; name: string; language: string }> = [];
    for (const v of voices) {
      const lang = (v.language || '').toLowerCase();
      if (!matchesTarget(lang)) continue;
      if (!v.identifier || seen.has(v.identifier)) continue;
      seen.add(v.identifier);
      rawFiltered.push({
        identifier: v.identifier,
        name: v.name || v.identifier,
        language: v.language,
      });
    }
    rawFiltered.sort((a, b) => {
      const aLocal = a.identifier.toLowerCase().includes('network') ? 1 : 0;
      const bLocal = b.identifier.toLowerCase().includes('network') ? 1 : 0;
      if (aLocal !== bLocal) return aLocal - bLocal;
      const aPri = isPrimaryRegion(a.language) ? 0 : 1;
      const bPri = isPrimaryRegion(b.language) ? 0 : 1;
      if (aPri !== bPri) return aPri - bPri;
      return a.name.localeCompare(b.name);
    });

    const seenNames = new Set<string>();
    const results: SystemTtsVoice[] = [];
    let counter = 0;
    for (const v of rawFiltered) {
      counter += 1;
      const parsed = parseFriendlySystemVoice(v.name, v.identifier, v.language, targetLocale, counter);
      const dedupKey = `${parsed.name}|${parsed.regionLabel ?? ''}|${parsed.isOffline ? 'local' : 'cloud'}`;
      if (seenNames.has(dedupKey)) continue;
      seenNames.add(dedupKey);
      results.push(parsed);
      if (results.length >= 16) break;
    }
    return results;
  } catch {
    return [];
  }
}

export type AudioCueType =
  | 'too_fast'
  | 'too_slow'
  | 'in_zone'
  | 'step_start'
  | 'countdown'
  | 'countdown_go'
  | 'km_split'
  | 'mile_split'
  | 'paused'
  | 'resumed'
  | 'workout_complete'
  | 'custom';

export interface AudioCueLogEntry {
  id: string;
  timestampMs: number;
  type: AudioCueType;
  text: string;
  locale: Locale;
}

export type HapticFeedbackKind = 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error';

const DEFAULT_CONFIG: AudioCoachConfig = {
  locale: 'en',
  voiceEnabled: true,
  hapticsEnabled: true,
  rate: 1.0,
  pitch: 1.0,
  volume: 1.0,
};

function getSpeechLanguageTag(locale: Locale, voiceLanguage?: string): string {
  if (voiceLanguage) {
    const lower = voiceLanguage.toLowerCase();
    if (locale === 'zh-CN' && isChineseLangTag(lower)) return voiceLanguage;
    if (locale === 'en' && lower.startsWith('en')) return voiceLanguage;
  }
  return locale === 'zh-CN' ? 'zh-CN' : 'en-US';
}

function resolveWebVoice(
  voiceId: string | undefined,
  effectiveLocale: Locale,
): SpeechSynthesisVoice | undefined {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return undefined;
  const voices = window.speechSynthesis.getVoices() ?? [];
  if (voices.length === 0) return undefined;
  if (voiceId) {
    const exact = voices.find((v) => v.voiceURI === voiceId || v.name === voiceId);
    if (exact) return exact;
  }
  // When no explicit voice is selected, pick a native voice matching the target speech language
  // so an English OS does not try to read Chinese text with an English voice.
  const preferredTag = effectiveLocale === 'zh-CN' ? 'zh-cn' : 'en-us';
  return (
    voices.find((v) => (v.lang || '').toLowerCase() === preferredTag) ??
    voices.find((v) =>
      effectiveLocale === 'zh-CN'
        ? isChineseLangTag(v.lang || '')
        : (v.lang || '').toLowerCase().startsWith('en'),
    )
  );
}

function playWebBeep(frequencyHz: number, durationMs: number): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(frequencyHz, ctx.currentTime);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
    osc.onended = () => {
      void ctx.close().catch(() => {});
    };
  } catch {
    // Ignore Web Audio autoplay restrictions
  }
}

export class AudioCoach {
  private config: AudioCoachConfig;
  private history: AudioCueLogEntry[] = [];
  private listeners = new Set<(entry: AudioCueLogEntry) => void>();
  private countdownTimers: Array<ReturnType<typeof setTimeout>> = [];
  private speechQueue: Array<{ text: string; type: AudioCueType }> = [];
  private isSpeaking = false;
  private speechFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private cueCounter = 0;

  constructor(initialConfig?: Partial<AudioCoachConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...initialConfig };
  }

  configure(partial: Partial<AudioCoachConfig>): void {
    this.config = { ...this.config, ...partial };
  }

  getConfig(): AudioCoachConfig {
    return { ...this.config };
  }

  getEffectiveLocale(override?: {
    locale?: Locale;
    voiceLocale?: Locale;
    voiceIdentifier?: string;
    voiceLanguage?: string;
  }): Locale {
    if (override?.voiceLocale) return override.voiceLocale;
    if (override?.voiceLanguage || override?.voiceIdentifier) {
      return inferLocaleFromVoice(
        override.voiceLanguage,
        override.voiceIdentifier,
        override.locale ?? this.config.voiceLocale ?? this.config.locale,
      );
    }
    if (this.config.voiceLocale) return this.config.voiceLocale;
    if (this.config.voiceLanguage || this.config.voiceIdentifier) {
      return inferLocaleFromVoice(
        this.config.voiceLanguage,
        this.config.voiceIdentifier,
        override?.locale ?? this.config.locale,
      );
    }
    return override?.locale ?? this.config.locale;
  }

  getHistory(): AudioCueLogEntry[] {
    return [...this.history];
  }

  clearHistory(): void {
    this.history = [];
  }

  subscribe(listener: (entry: AudioCueLogEntry) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitCue(type: AudioCueType, text: string): void {
    this.cueCounter += 1;
    const entry: AudioCueLogEntry = {
      id: `cue-${Date.now()}-${this.cueCounter}`,
      timestampMs: Date.now(),
      type,
      text,
      locale: this.config.locale,
    };
    this.history = [entry, ...this.history].slice(0, 30);
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  async triggerHaptic(kind: HapticFeedbackKind): Promise<void> {
    if (!this.config.hapticsEnabled || Platform.OS === 'web') {
      return;
    }
    try {
      switch (kind) {
        case 'light':
          await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          break;
        case 'medium':
          await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          break;
        case 'heavy':
          await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
          break;
        case 'success':
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          break;
        case 'warning':
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          break;
        case 'error':
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
          break;
      }
    } catch {
      // Haptics may be unsupported on simulators
    }
  }

  private clearSpeechQueue(): void {
    this.speechQueue = [];
    this.isSpeaking = false;
    if (this.speechFallbackTimer) {
      clearTimeout(this.speechFallbackTimer);
      this.speechFallbackTimer = null;
    }
  }

  private pumpSpeechQueue(): void {
    if (this.isSpeaking || this.speechQueue.length === 0) return;
    if (!this.config.voiceEnabled) {
      this.clearSpeechQueue();
      return;
    }
    const next = this.speechQueue.shift();
    if (!next) return;

    this.isSpeaking = true;
    const effectiveLocale = this.getEffectiveLocale();
    const lang = getSpeechLanguageTag(effectiveLocale, this.config.voiceLanguage);
    let settled = false;
    const finishItem = () => {
      if (settled) return;
      settled = true;
      if (this.speechFallbackTimer) {
        clearTimeout(this.speechFallbackTimer);
        this.speechFallbackTimer = null;
      }
      this.isSpeaking = false;
      this.pumpSpeechQueue();
    };
    this.speechFallbackTimer = setTimeout(finishItem, 8000);

    if (Platform.OS === 'web') {
      if (
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        typeof SpeechSynthesisUtterance !== 'undefined'
      ) {
        try {
          const utterance = new SpeechSynthesisUtterance(next.text);
          const matched = resolveWebVoice(this.config.voiceIdentifier, effectiveLocale);
          if (matched) {
            utterance.voice = matched;
            utterance.lang = matched.lang || lang;
          } else {
            utterance.lang = lang;
          }
          utterance.rate = this.config.rate;
          utterance.pitch = this.config.pitch;
          utterance.volume = this.config.volume;
          utterance.onend = finishItem;
          utterance.onerror = finishItem;
          window.speechSynthesis.speak(utterance);
        } catch {
          finishItem();
        }
      } else {
        finishItem();
      }
      return;
    }

    try {
      Speech.speak(next.text, {
        language: lang,
        ...(this.config.voiceIdentifier ? { voice: this.config.voiceIdentifier } : {}),
        rate: this.config.rate,
        pitch: this.config.pitch,
        volume: this.config.volume,
        onDone: finishItem,
        onStopped: finishItem,
        onError: finishItem,
      });
    } catch {
      finishItem();
    }
  }

  async stop(): Promise<void> {
    this.cancelCountdown();
    this.clearSpeechQueue();
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore web speech cancel errors
        }
      }
      return;
    }
    try {
      await Speech.stop();
    } catch {
      // Ignore native stop errors
    }
  }

  async speak(
    text: string,
    options?: { interrupt?: boolean; type?: AudioCueType },
  ): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;

    const cueType = options?.type ?? 'custom';
    this.emitCue(cueType, trimmed);

    if (!this.config.voiceEnabled) {
      return;
    }

    if (options?.interrupt) {
      this.clearSpeechQueue();
      if (Platform.OS === 'web') {
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          try {
            window.speechSynthesis.cancel();
          } catch {
            // Ignore web speech cancel errors
          }
        }
      } else {
        try {
          await Speech.stop();
        } catch {
          // Ignore native stop errors
        }
      }
    }

    this.speechQueue.push({ text: trimmed, type: cueType });
    this.pumpSpeechQueue();
  }

  /**
   * Immediately auditions a voice timbre sample (works even when voiceEnabled is off so users
   * can hear each voice clearly while configuring in Settings).
   */
  async previewVoiceSample(override?: {
    voiceIdentifier?: string;
    voiceLanguage?: string;
    voiceLocale?: Locale;
    rate?: number;
    pitch?: number;
    locale?: Locale;
    customText?: string;
    onDone?: () => void;
  }): Promise<void> {
    const rate = override?.rate ?? this.config.rate;
    const pitch = override?.pitch ?? this.config.pitch;
    const voiceId =
      override && 'voiceIdentifier' in override
        ? override.voiceIdentifier
        : this.config.voiceIdentifier;
    const voiceLang =
      override && 'voiceLanguage' in override
        ? override.voiceLanguage
        : this.config.voiceLanguage;

    // Derive spoken sample language from explicit voiceLocale -> selected voice's own language -> UI locale
    let effectiveLocale = override?.voiceLocale;
    if (!effectiveLocale && (voiceLang || voiceId)) {
      let detectedWebLang = voiceLang;
      if (!detectedWebLang && Platform.OS === 'web' && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        const found = (window.speechSynthesis.getVoices() ?? []).find(
          (v) => v.voiceURI === voiceId || v.name === voiceId,
        );
        if (found?.lang) detectedWebLang = found.lang;
      }
      effectiveLocale = inferLocaleFromVoice(
        detectedWebLang,
        voiceId,
        this.config.voiceLocale ?? override?.locale ?? this.config.locale,
      );
    }
    if (!effectiveLocale) {
      effectiveLocale = this.config.voiceLocale ?? override?.locale ?? this.config.locale;
    }

    const sampleText =
      override?.customText ??
      (effectiveLocale === 'zh-CN'
        ? '已完成第 3 公里，配速 5 分 20 秒，节奏很好。'
        : 'Kilometer 3 complete, pace 5:20, right on target.');

    await this.stop();
    const lang = getSpeechLanguageTag(effectiveLocale, voiceLang);
    const finishOnce = (() => {
      let called = false;
      return () => {
        if (called) return;
        called = true;
        override?.onDone?.();
      };
    })();

    if (Platform.OS === 'web') {
      if (
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        typeof SpeechSynthesisUtterance !== 'undefined'
      ) {
        try {
          const utterance = new SpeechSynthesisUtterance(sampleText);
          const matched = resolveWebVoice(voiceId, effectiveLocale);
          if (matched) {
            utterance.voice = matched;
            utterance.lang = matched.lang || lang;
          } else {
            utterance.lang = lang;
          }
          utterance.rate = rate;
          utterance.pitch = pitch;
          utterance.volume = this.config.volume;
          utterance.onend = finishOnce;
          utterance.onerror = finishOnce;
          // Small tick after cancel avoids Chrome dropping the first queued utterance
          setTimeout(() => {
            try {
              window.speechSynthesis.speak(utterance);
            } catch {
              finishOnce();
            }
          }, 30);
        } catch {
          finishOnce();
        }
      } else {
        finishOnce();
      }
      return;
    }

    try {
      Speech.speak(sampleText, {
        language: lang,
        ...(voiceId ? { voice: voiceId } : {}),
        rate,
        pitch,
        volume: this.config.volume,
        onDone: finishOnce,
        onStopped: finishOnce,
        onError: finishOnce,
      });
    } catch {
      finishOnce();
    }
  }

  async announcePaceAlert(
    direction: 'too_fast' | 'too_slow' | 'in_zone',
    currentPaceText: string,
    targetPaceText: string,
  ): Promise<void> {
    const key =
      direction === 'too_fast'
        ? 'tts.too_fast'
        : direction === 'too_slow'
          ? 'tts.too_slow'
          : 'tts.in_zone';
    const text = translate(this.getEffectiveLocale(), key, {
      pace: currentPaceText,
      target: targetPaceText,
    });
    await this.triggerHaptic(direction === 'in_zone' ? 'success' : 'warning');
    await this.speak(text, { interrupt: true, type: direction });
  }

  async announceStepStart(
    stepLabel: string,
    targetPaceText?: string,
    customCue?: string,
    options?: { interrupt?: boolean },
  ): Promise<void> {
    const loc = this.getEffectiveLocale();
    const baseText = targetPaceText
      ? translate(loc, 'tts.step_start_with_pace', {
          label: stepLabel,
          target: targetPaceText,
        })
      : translate(loc, 'tts.step_start', { label: stepLabel });

    const fullText = customCue ? `${baseText} ${customCue}` : baseText;
    await this.triggerHaptic('medium');
    await this.speak(fullText, {
      interrupt: options?.interrupt ?? true,
      type: 'step_start',
    });
  }

  async announceCountdown(secondsLeft: 3 | 2 | 1 | 0, nextStepLabel?: string): Promise<void> {
    const loc = this.getEffectiveLocale();
    if (secondsLeft === 0) {
      playWebBeep(1046, 220);
      await this.triggerHaptic('heavy');
      const goText = translate(loc, 'tts.countdown_go', {
        label: nextStepLabel ?? '',
      }).replace(/\s+\./g, '.');
      await this.speak(goText, { interrupt: true, type: 'countdown_go' });
      return;
    }

    playWebBeep(660, 120);
    await this.triggerHaptic('light');
    const text = translate(loc, 'tts.countdown', { seconds: secondsLeft });
    await this.speak(text, { interrupt: true, type: 'countdown' });
  }

  cancelCountdown(): void {
    for (const timer of this.countdownTimers) {
      clearTimeout(timer);
    }
    this.countdownTimers = [];
  }

  runCountdownSequence(nextStepLabel?: string, intervalMs = 1000): Promise<void> {
    this.cancelCountdown();
    return new Promise((resolve) => {
      const steps: Array<3 | 2 | 1 | 0> = [3, 2, 1, 0];
      steps.forEach((sec, index) => {
        const timer = setTimeout(() => {
          void this.announceCountdown(sec, nextStepLabel);
          if (index === steps.length - 1) {
            this.countdownTimers = [];
            resolve();
          }
        }, index * intervalMs);
        this.countdownTimers.push(timer);
      });
    });
  }

  async announceSplit(
    splitNumber: number,
    splitPaceText: string,
    unitSystem: UnitSystem,
  ): Promise<void> {
    const key = unitSystem === 'imperial' ? 'tts.mile_split' : 'tts.km_split';
    const type: AudioCueType = unitSystem === 'imperial' ? 'mile_split' : 'km_split';
    const text = translate(this.getEffectiveLocale(), key, {
      split: splitNumber,
      pace: splitPaceText,
    });
    await this.triggerHaptic('light');
    await this.speak(text, { interrupt: false, type });
  }

  async announcePauseState(paused: boolean): Promise<void> {
    const key = paused ? 'tts.paused' : 'tts.resumed';
    const text = translate(this.getEffectiveLocale(), key);
    await this.triggerHaptic('medium');
    await this.speak(text, { interrupt: true, type: paused ? 'paused' : 'resumed' });
  }

  async announceWorkoutComplete(
    distanceText: string,
    durationText: string,
    avgPaceText: string,
    options?: { interrupt?: boolean },
  ): Promise<void> {
    playWebBeep(880, 180);
    await this.triggerHaptic('success');
    const text = translate(this.getEffectiveLocale(), 'tts.workout_complete', {
      distance: distanceText,
      duration: durationText,
      pace: avgPaceText,
    });
    await this.speak(text, {
      interrupt: options?.interrupt ?? true,
      type: 'workout_complete',
    });
  }
}

export const audioCoach = new AudioCoach();
