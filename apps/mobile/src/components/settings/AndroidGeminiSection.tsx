import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useApp } from '../../store/AppContext';
import { InfoTipButton } from '../common/InfoTipButton';

export interface AndroidGeminiSectionProps {
  embedded?: boolean;
  hairlineColor?: string;
}

export function AndroidGeminiSection({
  embedded = true,
  hairlineColor: hairlineProp,
}: AndroidGeminiSectionProps): React.ReactElement {
  const { profile, updateProfile, theme, locale } = useApp();
  const { colors, surface, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const lineColor = hairlineProp ?? (isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border);

  const [expanded, setExpanded] = useState(false);

  const handleToggleDirectWrite = async (): Promise<void> => {
    await updateProfile({ allowOsAiDirectWrite: !profile.allowOsAiDirectWrite });
  };

  const rightSummary = profile.allowOsAiDirectWrite
    ? isZh
      ? '直接写入'
      : 'Direct'
    : isZh
      ? '待审确认'
      : 'Confirm';

  const content = (
    <View>
      <View
        style={[
          styles.triggerRow,
          embedded
            ? {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: lineColor,
              }
            : null,
        ]}
      >
        <View style={styles.labelCluster}>
          <Pressable
            onPress={() => setExpanded((v) => !v)}
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
              {isZh ? 'Android Gemini 接入' : 'Gemini AppFunctions'}
            </Text>
          </Pressable>
          <InfoTipButton
            title={isZh ? 'Android Gemini 接入' : 'Gemini AppFunctions'}
            items={
              isZh
                ? ['关闭「直接写入」时，系统 Gemini 发起的修改会先进入待审提案确认；开启后直接生效。']
                : ['When Direct Apply is off, changes requested via system Gemini queue for review first.']
            }
          />
        </View>

        <Pressable
          onPress={() => setExpanded((v) => !v)}
          hitSlop={8}
          style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
        >
          <Text
            style={[
              styles.rowValue,
              { color: expanded ? colors.accent : colors.textSecondary },
            ]}
          >
            {rightSummary} {expanded ? '▾' : '▸'}
          </Text>
        </Pressable>
      </View>

      {expanded ? (
        <View
          style={[
            styles.drawer,
            {
              backgroundColor: colors.surfaceMuted,
              borderTopColor: lineColor,
            },
          ]}
        >
          <Pressable
            onPress={() => {
              void handleToggleDirectWrite();
            }}
            style={({ pressed }) => [
              styles.subToggleRow,
              { opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <Text style={[styles.subLabel, { color: colors.textPrimary }]}>
              {isZh ? '允许跳过确认直接写入' : 'Direct Apply (skip confirm)'}
            </Text>
            <Text
              style={[
                styles.subValue,
                {
                  color: profile.allowOsAiDirectWrite
                    ? colors.warning
                    : colors.textMuted,
                },
              ]}
            >
              {profile.allowOsAiDirectWrite ? (isZh ? '开启' : 'ON') : isZh ? '关闭' : 'OFF'}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  if (!embedded) {
    return (
      <View style={surface.cardStyle}>
        <View
          style={{
            borderRadius: Math.max(0, surface.cardRadius - surface.cardBorderWidth),
            overflow: 'hidden',
          }}
        >
          {content}
        </View>
      </View>
    );
  }

  return content;
}

const styles = StyleSheet.create({
  triggerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 10,
  },
  labelCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flex: 1,
  },
  rowLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  rowValue: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  drawer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  subToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  subLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  subValue: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
});
