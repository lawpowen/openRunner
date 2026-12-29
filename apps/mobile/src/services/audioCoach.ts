import { Platform } from 'react-native';
import * as Speech from 'expo-speech';
import * as Haptics from 'expo-haptics';
import type { Locale, UnitSystem } from '@openrunner/core';
import { translate } from '../i18n';

export interface AudioCoachConfig {
  locale: Locale;
  voiceEnabled: boolean;
  hapticsEnabled: boolean;
  voiceIdentifier?: string;
  rate: number;
  pitch: number;
  volume: number;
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

export async function listAvailableSystemVoices(locale: Locale): Promise<SystemTtsVoice[]> {
  const targetPrefix = locale === 'zh-CN' ? 'zh' : 'en';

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
      .filter((v) => v.lang && (v.lang.toLowerCase().startsWith(targetPrefix) || v.lang.toLowerCase().startsWith('zh') || v.lang.toLowerCase().startsWith('en')))
      .map((v) => ({
        identifier: v.voiceURI || v.name,
        name: v.name,
        language: v.lang,
      }));
    mapped.sort((a, b) => {
      const aMatch = a.language.toLowerCase().startsWith(targetPrefix) ? 0 : 1;
      const bMatch = b.language.toLowerCase().startsWith(targetPrefix) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return a.name.localeCompare(b.name);
    });
    return mapped.slice(0, 14);
  }

  try {
    const voices = await Speech.getAvailableVoicesAsync();
    const seen = new Set<string>();
    const filtered: SystemTtsVoice[] = [];
    for (const v of voices) {
      const lang = (v.language || '').toLowerCase();
      if (!lang.startsWith(targetPrefix) && !lang.startsWith('zh') && !lang.startsWith('en')) {
        continue;
      }
      if (!v.identifier || seen.has(v.identifier)) continue;
      seen.add(v.identifier);
      filtered.push({
        identifier: v.identifier,
        name: v.name || v.identifier,
        language: v.language,
      });
    }
    filtered.sort((a, b) => {
      const aMatch = a.language.toLowerCase().startsWith(targetPrefix) ? 0 : 1;
      const bMatch = b.language.toLowerCase().startsWith(targetPrefix) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return a.name.localeCompare(b.name);
    });
    return filtered.slice(0, 14);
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

function getSpeechLanguageTag(locale: Locale): string {
  return locale === 'zh-CN' ? 'zh-CN' : 'en-US';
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

    const lang = getSpeechLanguageTag(this.config.locale);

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
          utterance.lang = lang;
          utterance.rate = this.config.rate;
          utterance.pitch = this.config.pitch;
          utterance.volume = this.config.volume;
          if (this.config.voiceIdentifier) {
            const matched = (window.speechSynthesis.getVoices() ?? []).find(
              (v) => v.voiceURI === this.config.voiceIdentifier || v.name === this.config.voiceIdentifier,
            );
            if (matched) {
              utterance.voice = matched;
            }
          }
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
    rate?: number;
    pitch?: number;
    locale?: Locale;
    customText?: string;
  }): Promise<void> {
    const loc = override?.locale ?? this.config.locale;
    const rate = override?.rate ?? this.config.rate;
    const pitch = override?.pitch ?? this.config.pitch;
    const voiceId =
      override && 'voiceIdentifier' in override
        ? override.voiceIdentifier
        : this.config.voiceIdentifier;
    const sampleText =
      override?.customText ??
      (loc === 'zh-CN'
        ? '当前坡度配速五分三十秒，节奏很稳，保持轻松呼吸。'
        : 'Grade adjusted pace five thirty per kilometer. Smooth rhythm, stay relaxed.');

    await this.stop();
    const lang = getSpeechLanguageTag(loc);

    if (Platform.OS === 'web') {
      if (
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        typeof SpeechSynthesisUtterance !== 'undefined'
      ) {
        try {
          const utterance = new SpeechSynthesisUtterance(sampleText);
          utterance.lang = lang;
          utterance.rate = rate;
          utterance.pitch = pitch;
          utterance.volume = this.config.volume;
          if (voiceId) {
            const matched = (window.speechSynthesis.getVoices() ?? []).find(
              (v) => v.voiceURI === voiceId || v.name === voiceId,
            );
            if (matched) utterance.voice = matched;
          }
          window.speechSynthesis.speak(utterance);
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
    const text = translate(this.config.locale, key, {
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
    const baseText = targetPaceText
      ? translate(this.config.locale, 'tts.step_start_with_pace', {
          label: stepLabel,
          target: targetPaceText,
        })
      : translate(this.config.locale, 'tts.step_start', { label: stepLabel });

    const fullText = customCue ? `${baseText} ${customCue}` : baseText;
    await this.triggerHaptic('medium');
    await this.speak(fullText, { interrupt: true, type: 'step_start' });
  }

  async announceCountdown(secondsLeft: 3 | 2 | 1 | 0, nextStepLabel?: string): Promise<void> {
    if (secondsLeft === 0) {
      playWebBeep(1046, 220);
      await this.triggerHaptic('heavy');
      const goText = translate(this.config.locale, 'tts.countdown_go', {
        label: nextStepLabel ?? '',
      }).replace(/\s+\./g, '.');
      await this.speak(goText, { interrupt: true, type: 'countdown_go' });
      return;
    }

    playWebBeep(660, 120);
    await this.triggerHaptic('light');
    const text = translate(this.config.locale, 'tts.countdown', { seconds: secondsLeft });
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
    const text = translate(this.config.locale, key, {
      split: splitNumber,
      pace: splitPaceText,
    });
    await this.triggerHaptic('light');
    await this.speak(text, { interrupt: false, type });
  }

  async announcePauseState(paused: boolean): Promise<void> {
    const key = paused ? 'tts.paused' : 'tts.resumed';
    const text = translate(this.config.locale, key);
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
    const text = translate(this.config.locale, 'tts.workout_complete', {
      distance: distanceText,
      duration: durationText,
      pace: avgPaceText,
    });
    await this.speak(text, { interrupt: true, type: 'workout_complete' });
  }
}

export const audioCoach = new AudioCoach();
