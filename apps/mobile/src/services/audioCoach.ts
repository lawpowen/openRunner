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
}

function formatSystemVoiceDisplayName(rawName: string, language: string, indexInLang: number): string {
  const trimmed = (rawName || '').trim();
  // Android Google TTS often returns raw machine IDs like "cmn-cn-x-ccc-local" or "zh-cn-x-ccd-network"
  const androidIdMatch = trimmed.match(/^(zh|cmn|yue|en)[-_]([a-z]{2})[-_]x[-_]([a-z0-9]+)[-_](local|network)$/i);
  if (androidIdMatch) {
    const [, langCode, region, variant, mode] = androidIdMatch;
    const isZhVoice = isChineseLangTag(langCode ?? language);
    const modeTag = (mode ?? '').toLowerCase() === 'network' ? (isZhVoice ? '云端' : 'Cloud') : isZhVoice ? '本地' : 'Local';
    const regionTag = (region ?? '').toUpperCase();
    return isZhVoice
      ? `中文音色 ${indexInLang} (${variant?.toUpperCase()} · ${modeTag})`
      : `English ${indexInLang} (${regionTag}-${variant?.toUpperCase()} · ${modeTag})`;
  }
  return trimmed || `${language} #${indexInLang}`;
}

export async function listAvailableSystemVoices(locale: Locale): Promise<SystemTtsVoice[]> {
  const preferZh = locale === 'zh-CN';
  const matchesPreferred = (lang: string) =>
    preferZh ? isChineseLangTag(lang) : lang.toLowerCase().startsWith('en');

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

    const mapped = raw
      .filter((v) => v.lang && (isChineseLangTag(v.lang) || v.lang.toLowerCase().startsWith('en')))
      .map((v) => ({
        identifier: v.voiceURI || v.name,
        name: v.name,
        language: v.lang,
      }));
    mapped.sort((a, b) => {
      const aMatch = matchesPreferred(a.language) ? 0 : 1;
      const bMatch = matchesPreferred(b.language) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return a.name.localeCompare(b.name);
    });
    return mapped.slice(0, 16);
  }

  try {
    const voices = await Speech.getAvailableVoicesAsync();
    const seen = new Set<string>();
    const rawFiltered: Array<{ identifier: string; name: string; language: string }> = [];
    for (const v of voices) {
      const lang = (v.language || '').toLowerCase();
      if (!isChineseLangTag(lang) && !lang.startsWith('en')) {
        continue;
      }
      if (!v.identifier || seen.has(v.identifier)) continue;
      seen.add(v.identifier);
      rawFiltered.push({
        identifier: v.identifier,
        name: v.name || v.identifier,
        language: v.language,
      });
    }
    rawFiltered.sort((a, b) => {
      const aMatch = matchesPreferred(a.language) ? 0 : 1;
      const bMatch = matchesPreferred(b.language) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      // Prefer local voices before network voices on Android for offline reliability
      const aLocal = a.identifier.toLowerCase().includes('local') ? 0 : 1;
      const bLocal = b.identifier.toLowerCase().includes('local') ? 0 : 1;
      if (aLocal !== bLocal) return aLocal - bLocal;
      return a.name.localeCompare(b.name);
    });
    let zhIdx = 0;
    let enIdx = 0;
    return rawFiltered.slice(0, 16).map((v) => {
      const isZhV = isChineseLangTag(v.language);
      const idx = isZhV ? ++zhIdx : ++enIdx;
      return {
        identifier: v.identifier,
        name: formatSystemVoiceDisplayName(v.name, v.language, idx),
        language: v.language,
      };
    });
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

  async stop(): Promise<void> {
    this.cancelCountdown();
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

    this.emitCue(options?.type ?? 'custom', trimmed);

    if (!this.config.voiceEnabled) {
      return;
    }

    const effectiveLocale = this.getEffectiveLocale();
    const lang = getSpeechLanguageTag(effectiveLocale, this.config.voiceLanguage);

    if (Platform.OS === 'web') {
      if (
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        typeof SpeechSynthesisUtterance !== 'undefined'
      ) {
        try {
          if (options?.interrupt) {
            window.speechSynthesis.cancel();
          }
          const utterance = new SpeechSynthesisUtterance(trimmed);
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
          window.speechSynthesis.speak(utterance);
        } catch {
          // Ignore unsupported browser TTS environments
        }
      }
      return;
    }

    try {
      if (options?.interrupt) {
        await Speech.stop();
      }
      Speech.speak(trimmed, {
        language: lang,
        ...(this.config.voiceIdentifier ? { voice: this.config.voiceIdentifier } : {}),
        rate: this.config.rate,
        pitch: this.config.pitch,
        volume: this.config.volume,
      });
    } catch {
      // Ignore TTS runtime errors
    }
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
        ? '当前坡度配速五分三十秒，节奏很稳，保持轻松呼吸。'
        : 'Grade adjusted pace five thirty per kilometer. Smooth rhythm, stay relaxed.');

    await this.stop();
    const lang = getSpeechLanguageTag(effectiveLocale, voiceLang);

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
          // Small tick after cancel avoids Chrome dropping the first queued utterance
          setTimeout(() => {
            try {
              window.speechSynthesis.speak(utterance);
            } catch {
              // Ignore browser speech errors
            }
          }, 30);
        } catch {
          // Ignore browser speech errors
        }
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
      });
    } catch {
      // Ignore native speech errors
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
    await this.speak(fullText, { interrupt: true, type: 'step_start' });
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
  ): Promise<void> {
    playWebBeep(880, 180);
    await this.triggerHaptic('success');
    const text = translate(this.getEffectiveLocale(), 'tts.workout_complete', {
      distance: distanceText,
      duration: durationText,
      pace: avgPaceText,
    });
    await this.speak(text, { interrupt: true, type: 'workout_complete' });
  }
}

export const audioCoach = new AudioCoach();
