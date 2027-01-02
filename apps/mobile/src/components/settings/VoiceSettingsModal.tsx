import React, { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { Locale } from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import { InfoTipButton } from '../common/InfoTipButton';
import {
  audioCoach,
  inferLocaleFromVoice,
  listAvailableSystemVoices,
  type SystemTtsVoice,
} from '../../services/audioCoach';

export interface VoiceSettingsModalProps {
  visible: boolean;
  onClose: () => void;
}

const SPEED_OPTIONS = [0.85, 1.0, 1.1, 1.25] as const;
const PITCH_OPTIONS = [
  { value: 0.88, labelZh: '低沉', labelEn: 'Low' },
  { value: 1.0, labelZh: '自然', labelEn: 'Normal' },
  { value: 1.12, labelZh: '明亮', labelEn: 'Bright' },
] as const;

const SYSTEM_DEFAULT_KEY = '__default__';

export function VoiceSettingsModal({
  visible,
  onClose,
}: VoiceSettingsModalProps): React.ReactElement {
  const { locale, coachingSettings, updateCoachingSettings, theme } = useCoreApp();
  const { colors, surface, typography } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = theme.skinId === 'zine';
  const isChrono = theme.skinId === 'chrono';
  const hairline = isZine ? 'rgba(13, 13, 13, 0.16)' : colors.border;

  const effectiveVoiceLocale: Locale =
    coachingSettings.voiceLocale === 'zh-CN' || coachingSettings.voiceLocale === 'en'
      ? coachingSettings.voiceLocale
      : coachingSettings.voiceLanguage || coachingSettings.voiceIdentifier
        ? inferLocaleFromVoice(
            coachingSettings.voiceLanguage,
            coachingSettings.voiceIdentifier,
            locale,
          )
        : locale;

  const [voices, setVoices] = useState<SystemTtsVoice[]>([]);
  const [voicesLoaded, setVoicesLoaded] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setPlayingId(null);
      return;
    }
    let active = true;
    setVoicesLoaded(false);
    void listAvailableSystemVoices(effectiveVoiceLocale).then((list) => {
      if (!active) return;
      setVoices(list);
      setVoicesLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [visible, effectiveVoiceLocale]);

  useEffect(() => {
    return () => {
      void audioCoach.stop();
    };
  }, []);

  const handleClose = () => {
    void audioCoach.stop();
    setPlayingId(null);
    onClose();
  };

  const currentRate = coachingSettings.voiceRate ?? 1.0;
  const currentPitch = coachingSettings.voicePitch ?? 1.0;

  const audition = (
    playKey: string,
    opts: {
      voiceLocale: Locale;
      voiceIdentifier?: string;
      voiceLanguage?: string;
      rate: number;
      pitch: number;
    },
  ) => {
    setPlayingId(playKey);
    void audioCoach.previewVoiceSample({
      locale,
      voiceLocale: opts.voiceLocale,
      voiceIdentifier: opts.voiceIdentifier,
      voiceLanguage: opts.voiceLanguage,
      rate: opts.rate,
      pitch: opts.pitch,
      onDone: () => {
        setPlayingId((curr) => (curr === playKey ? null : curr));
      },
    });
  };

  const selectedRowKey = coachingSettings.voiceIdentifier || SYSTEM_DEFAULT_KEY;

  const closestPitchValue = PITCH_OPTIONS.reduce((best, opt) =>
    Math.abs(opt.value - currentPitch) < Math.abs(best.value - currentPitch) ? opt : best,
  ).value;

  const closestSpeedValue = SPEED_OPTIONS.reduce((best, val) =>
    Math.abs(val - currentRate) < Math.abs(best - currentRate) ? val : best,
  );

  const trackRadius = isZine || isChrono ? 8 : 10;
  const thumbRadius = isZine || isChrono ? 5 : 7;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={handleClose}
    >
      <View style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={handleClose} />

        <View style={[surface.cardStyle, styles.sheet]}>
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: hairline }]}>
            <Text style={[typography.h2, { color: colors.textPrimary }]}>
              {isZh ? '带跑声音' : 'Coaching Voice'}
            </Text>
            <Pressable
              onPress={handleClose}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '关闭' : 'Close'}
              style={({ pressed }) => [
                surface.subtleWellStyle,
                styles.closeShell,
                { borderRadius: isZine || isChrono ? 6 : 10, opacity: pressed ? 0.72 : 1 },
              ]}
            >
              <Ionicons name="close" size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.body}
            showsVerticalScrollIndicator={false}
          >
            {/* 1. Spoken Language */}
            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
                {isZh ? '播报语言' : 'LANGUAGE'}
              </Text>
              <View
                style={[
                  styles.segTrack,
                  { backgroundColor: colors.surfaceMuted, borderRadius: trackRadius },
                ]}
              >
                {(
                  [
                    { id: 'auto' as const, label: isZh ? '跟随界面' : 'Auto' },
                    { id: 'zh-CN' as const, label: '中文' },
                    { id: 'en' as const, label: 'English' },
                  ] as const
                ).map((opt) => {
                  const active = (coachingSettings.voiceLocale ?? 'auto') === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => {
                        const nextEffLocale: Locale = opt.id === 'auto' ? locale : opt.id;
                        const keepVoice =
                          Boolean(coachingSettings.voiceIdentifier) &&
                          inferLocaleFromVoice(
                            coachingSettings.voiceLanguage,
                            coachingSettings.voiceIdentifier,
                            nextEffLocale,
                          ) === nextEffLocale;
                        const nextId = keepVoice ? coachingSettings.voiceIdentifier : undefined;
                        const nextLang = keepVoice ? coachingSettings.voiceLanguage : undefined;
                        const nextName = keepVoice ? coachingSettings.voiceName : undefined;
                        updateCoachingSettings({
                          voiceLocale: opt.id,
                          voiceIdentifier: nextId,
                          voiceLanguage: nextLang,
                          voiceName: nextName,
                        });
                        audition(nextId || SYSTEM_DEFAULT_KEY, {
                          voiceLocale: nextEffLocale,
                          voiceIdentifier: nextId,
                          voiceLanguage: nextLang,
                          rate: currentRate,
                          pitch: currentPitch,
                        });
                      }}
                      style={[
                        styles.segItem,
                        {
                          borderRadius: thumbRadius,
                          backgroundColor: active ? colors.surface : 'transparent',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segText,
                          {
                            color: active ? colors.textPrimary : colors.textSecondary,
                            fontWeight: active ? '600' : '500',
                          },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* 2. Clean Voice Radio List */}
            <View style={styles.section}>
              <View style={styles.sectionHeaderRow}>
                <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
                  {isZh ? '发音人' : 'VOICE'}
                </Text>
                {voicesLoaded && voices.length === 0 ? (
                  <InfoTipButton
                    title={isZh ? '更多发音人' : 'More Voices'}
                    items={
                      isZh
                        ? ['可在手机「系统设置 → 文字转语音」安装更多中文语音包。']
                        : ['Install additional voices in System Settings → Text-to-Speech.']
                    }
                  />
                ) : null}
              </View>

              <View
                style={[
                  styles.voiceListWrap,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderRadius: isZine || isChrono ? 8 : 12,
                  },
                ]}
              >
                {/* Row 0: System Default */}
                {(() => {
                  const isSelected = selectedRowKey === SYSTEM_DEFAULT_KEY;
                  const isPlaying = playingId === SYSTEM_DEFAULT_KEY;
                  return (
                    <Pressable
                      onPress={() => {
                        if (isPlaying) {
                          void audioCoach.stop();
                          setPlayingId(null);
                          return;
                        }
                        updateCoachingSettings({
                          voiceIdentifier: undefined,
                          voiceLanguage: undefined,
                          voiceName: undefined,
                        });
                        audition(SYSTEM_DEFAULT_KEY, {
                          voiceLocale: effectiveVoiceLocale,
                          voiceIdentifier: undefined,
                          voiceLanguage: undefined,
                          rate: currentRate,
                          pitch: currentPitch,
                        });
                      }}
                      style={({ pressed }) => [
                        styles.voiceRow,
                        { opacity: pressed ? 0.72 : 1 },
                      ]}
                    >
                      <View
                        style={[
                          styles.playShell,
                          {
                            backgroundColor: isPlaying ? colors.accentSoft : colors.surface,
                            borderRadius: 8,
                          },
                        ]}
                      >
                        <Ionicons
                          name={isPlaying ? 'volume-high' : 'play'}
                          size={14}
                          color={isPlaying ? colors.accent : colors.textSecondary}
                        />
                      </View>

                      <View style={styles.voiceMetaCol}>
                        <Text
                          style={[
                            styles.voiceName,
                            {
                              color: isSelected ? colors.textPrimary : colors.textPrimary,
                              fontWeight: isSelected ? '600' : '500',
                            },
                          ]}
                        >
                          {isZh ? '系统默认' : 'System Default'}
                        </Text>
                        <View style={styles.tagRow}>
                          <View
                            style={[
                              styles.miniTag,
                              { backgroundColor: colors.surface, borderRadius: 6 },
                            ]}
                          >
                            <Text style={[styles.miniTagText, { color: colors.textMuted }]}>
                              {isZh ? '默认' : 'Default'}
                            </Text>
                          </View>
                        </View>
                      </View>

                      {isSelected ? (
                        <Ionicons name="checkmark" size={18} color={colors.accent} />
                      ) : null}
                    </Pressable>
                  );
                })()}

                {/* Filtered System Voices */}
                {voices.map((voice) => {
                  const isSelected = selectedRowKey === voice.identifier;
                  const isPlaying = playingId === voice.identifier;
                  return (
                    <Pressable
                      key={voice.identifier}
                      onPress={() => {
                        if (isPlaying) {
                          void audioCoach.stop();
                          setPlayingId(null);
                          return;
                        }
                        updateCoachingSettings({
                          voiceIdentifier: voice.identifier,
                          voiceLanguage: voice.language,
                          voiceName: voice.name,
                        });
                        audition(voice.identifier, {
                          voiceLocale: effectiveVoiceLocale,
                          voiceIdentifier: voice.identifier,
                          voiceLanguage: voice.language,
                          rate: currentRate,
                          pitch: currentPitch,
                        });
                      }}
                      style={({ pressed }) => [
                        styles.voiceRow,
                        {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: hairline,
                          opacity: pressed ? 0.72 : 1,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.playShell,
                          {
                            backgroundColor: isPlaying ? colors.accentSoft : colors.surface,
                            borderRadius: 8,
                          },
                        ]}
                      >
                        <Ionicons
                          name={isPlaying ? 'volume-high' : 'play'}
                          size={14}
                          color={isPlaying ? colors.accent : colors.textSecondary}
                        />
                      </View>

                      <View style={styles.voiceMetaCol}>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.voiceName,
                            {
                              color: colors.textPrimary,
                              fontWeight: isSelected ? '600' : '500',
                            },
                          ]}
                        >
                          {voice.name}
                        </Text>
                        <View style={styles.tagRow}>
                          <View
                            style={[
                              styles.miniTag,
                              { backgroundColor: colors.surface, borderRadius: 6 },
                            ]}
                          >
                            <Text style={[styles.miniTagText, { color: colors.textMuted }]}>
                              {voice.isOffline
                                ? isZh
                                  ? '本地'
                                  : 'Offline'
                                : isZh
                                  ? '云端'
                                  : 'Cloud'}
                            </Text>
                          </View>
                          {voice.regionLabel && voice.regionLabel !== voice.name ? (
                            <View
                              style={[
                                styles.miniTag,
                                { backgroundColor: colors.surface, borderRadius: 6 },
                              ]}
                            >
                              <Text style={[styles.miniTagText, { color: colors.textMuted }]}>
                                {voice.regionLabel}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </View>

                      {isSelected ? (
                        <Ionicons name="checkmark" size={18} color={colors.accent} />
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* 3. Speed & Pitch */}
            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
                {isZh ? '语速' : 'SPEED'}
              </Text>
              <View
                style={[
                  styles.segTrack,
                  { backgroundColor: colors.surfaceMuted, borderRadius: trackRadius },
                ]}
              >
                {SPEED_OPTIONS.map((rate) => {
                  const active = closestSpeedValue === rate;
                  return (
                    <Pressable
                      key={rate}
                      onPress={() => {
                        updateCoachingSettings({ voiceRate: rate });
                        audition(selectedRowKey, {
                          voiceLocale: effectiveVoiceLocale,
                          voiceIdentifier: coachingSettings.voiceIdentifier,
                          voiceLanguage: coachingSettings.voiceLanguage,
                          rate,
                          pitch: currentPitch,
                        });
                      }}
                      style={[
                        styles.segItem,
                        {
                          borderRadius: thumbRadius,
                          backgroundColor: active ? colors.surface : 'transparent',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segText,
                          {
                            color: active ? colors.textPrimary : colors.textSecondary,
                            fontWeight: active ? '600' : '500',
                            fontFamily: typography.mono.fontFamily,
                          },
                        ]}
                      >
                        {rate}×
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
                {isZh ? '音调' : 'PITCH'}
              </Text>
              <View
                style={[
                  styles.segTrack,
                  { backgroundColor: colors.surfaceMuted, borderRadius: trackRadius },
                ]}
              >
                {PITCH_OPTIONS.map((opt) => {
                  const active = closestPitchValue === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      onPress={() => {
                        updateCoachingSettings({ voicePitch: opt.value });
                        audition(selectedRowKey, {
                          voiceLocale: effectiveVoiceLocale,
                          voiceIdentifier: coachingSettings.voiceIdentifier,
                          voiceLanguage: coachingSettings.voiceLanguage,
                          rate: currentRate,
                          pitch: opt.value,
                        });
                      }}
                      style={[
                        styles.segItem,
                        {
                          borderRadius: thumbRadius,
                          backgroundColor: active ? colors.surface : 'transparent',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segText,
                          {
                            color: active ? colors.textPrimary : colors.textSecondary,
                            fontWeight: active ? '600' : '500',
                          },
                        ]}
                      >
                        {isZh ? opt.labelZh : opt.labelEn}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </ScrollView>

          {/* Footer */}
          <View style={[styles.footer, { borderTopColor: hairline }]}>
            <Pressable
              onPress={() => {
                if (playingId) {
                  void audioCoach.stop();
                  setPlayingId(null);
                  return;
                }
                audition(selectedRowKey, {
                  voiceLocale: effectiveVoiceLocale,
                  voiceIdentifier: coachingSettings.voiceIdentifier,
                  voiceLanguage: coachingSettings.voiceLanguage,
                  rate: currentRate,
                  pitch: currentPitch,
                });
              }}
              style={({ pressed }) => [
                surface.subtleWellStyle,
                styles.secondaryBtn,
                {
                  borderRadius: isZine || isChrono ? 6 : 10,
                  opacity: pressed ? 0.72 : 1,
                },
              ]}
            >
              <Ionicons
                name={playingId ? 'stop' : 'play'}
                size={15}
                color={colors.textPrimary}
              />
              <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                {playingId
                  ? isZh
                    ? '停止'
                    : 'Stop'
                  : isZh
                    ? '试听'
                    : 'Play'}
              </Text>
            </Pressable>

            <Pressable
              onPress={handleClose}
              style={({ pressed }) => [
                styles.primaryBtn,
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.accent,
                  borderRadius: isZine || isChrono ? 6 : 10,
                },
              ]}
            >
              <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
                {isZh ? '完成' : 'Done'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 16,
  },
  sheet: {
    maxHeight: '86%',
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  closeShell: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flexShrink: 1,
  },
  body: {
    padding: 16,
    gap: 16,
  },
  section: {
    gap: 8,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 24,
  },
  sectionLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  segTrack: {
    flexDirection: 'row',
    padding: 3,
    gap: 3,
  },
  segItem: {
    flex: 1,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segText: {
    fontSize: 13,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  voiceListWrap: {
    overflow: 'hidden',
  },
  voiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 12,
  },
  playShell: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceMetaCol: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  voiceName: {
    fontSize: 14,
    lineHeight: 18,
  },
  tagRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  miniTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  miniTagText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '500',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  secondaryBtn: {
    height: 44,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
  primaryBtn: {
    flex: 1,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
