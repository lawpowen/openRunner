import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { useApp } from '../../store/AppContext';
import {
  APP_ICON_OPTIONS,
  DEFAULT_APP_ICON_ID,
  getCurrentAppIcon,
  isNativeDynamicIconSupported,
  setAppIcon,
  type AppIconId,
} from '../../services/appIconSwitcher';

export function AppIconArtwork({
  iconId,
  size = 48,
}: {
  iconId: AppIconId;
  size?: number;
}): React.ReactElement {
  switch (iconId) {
    case 'r5':
      return (
        <Svg width={size} height={size} viewBox="0 0 1024 1024">
          <Defs>
            <LinearGradient id="openrunner_r5_grad" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0%" stopColor="#FF632D" />
              <Stop offset="100%" stopColor="#D92312" />
            </LinearGradient>
          </Defs>
          <Rect width="1024" height="1024" fill="url(#openrunner_r5_grad)" />
          <Circle cx="530" cy="242" r="52" fill="#FFFFFF" />
          <Path
            d="M492 368 C588 364, 672 394, 668 456 C666 492, 636 508, 578 510"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="64"
            strokeLinecap="round"
          />
          <Path
            d="M446 558 C554 590, 646 650, 722 758"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="68"
            strokeLinecap="round"
          />
          <Path
            d="M266 462 C336 394, 412 364, 492 368"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="64"
            strokeLinecap="round"
          />
          <Path
            d="M492 368 C466 478, 422 614, 302 758"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="68"
            strokeLinecap="round"
          />
        </Svg>
      );

    case 't4':
      return (
        <Svg width={size} height={size} viewBox="0 0 1024 1024">
          <Rect width="1024" height="1024" fill="#F7F5F0" />
          <Path
            d="M254 744 C254 484, 412 316, 734 316"
            fill="none"
            stroke="#141820"
            strokeWidth="68"
            strokeLinecap="round"
          />
          <Path
            d="M398 744 C398 558, 502 454, 734 454"
            fill="none"
            stroke="#FF4D24"
            strokeWidth="68"
            strokeLinecap="round"
          />
          <Path
            d="M540 744 C540 634, 606 592, 734 592"
            fill="none"
            stroke="#141820"
            strokeWidth="46"
            strokeLinecap="round"
            opacity="0.18"
          />
        </Svg>
      );

    case 't4d':
      return (
        <Svg width={size} height={size} viewBox="0 0 1024 1024">
          <Rect width="1024" height="1024" fill="#11141B" />
          <Path
            d="M254 744 C254 484, 412 316, 734 316"
            fill="none"
            stroke="#F8FAFC"
            strokeWidth="68"
            strokeLinecap="round"
          />
          <Path
            d="M398 744 C398 558, 502 454, 734 454"
            fill="none"
            stroke="#FF4D24"
            strokeWidth="68"
            strokeLinecap="round"
          />
          <Path
            d="M540 744 C540 634, 606 592, 734 592"
            fill="none"
            stroke="#F8FAFC"
            strokeWidth="46"
            strokeLinecap="round"
            opacity="0.22"
          />
        </Svg>
      );

    case 'r6':
    default:
      return (
        <Svg width={size} height={size} viewBox="0 0 1024 1024">
          <Rect width="1024" height="1024" fill="#F7F5F0" />
          <Path
            d="M492 368 C588 364, 672 394, 668 456 C666 492, 636 508, 578 510"
            fill="none"
            stroke="#FF4D24"
            strokeWidth="64"
            strokeLinecap="round"
          />
          <Path
            d="M446 558 C554 590, 646 650, 722 758"
            fill="none"
            stroke="#FF4D24"
            strokeWidth="68"
            strokeLinecap="round"
          />
          <Circle cx="530" cy="242" r="52" fill="#141820" />
          <Path
            d="M266 462 C336 394, 412 364, 492 368"
            fill="none"
            stroke="#141820"
            strokeWidth="64"
            strokeLinecap="round"
          />
          <Path
            d="M492 368 C466 478, 422 614, 302 758"
            fill="none"
            stroke="#141820"
            strokeWidth="68"
            strokeLinecap="round"
          />
        </Svg>
      );
  }
}

export function AppIconPickerCard(): React.ReactElement {
  const { locale, skinId, theme } = useApp();
  const { colors, surface, typography } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;
  const tileRadius = isZine || isChrono ? 8 : 12;

  const [activeIcon, setActiveIcon] = useState<AppIconId>(DEFAULT_APP_ICON_ID);
  const [busyId, setBusyId] = useState<AppIconId | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<boolean>(false);

  useEffect(() => {
    let mounted = true;
    void getCurrentAppIcon().then((current) => {
      if (mounted) {
        setActiveIcon(current);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  const activeMeta =
    APP_ICON_OPTIONS.find((item) => item.id === activeIcon) ?? APP_ICON_OPTIONS[0]!;

  const handleSelect = async (nextId: AppIconId): Promise<void> => {
    if (busyId) return;
    if (nextId === activeIcon) {
      setStatusError(false);
      setStatusMessage(
        isZh
          ? `当前已在使用 ${activeMeta.code}（${activeMeta.nameZh}）`
          : `Already using ${activeMeta.code} (${activeMeta.nameEn})`,
      );
      return;
    }

    setBusyId(nextId);
    setStatusError(false);

    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync().catch(() => {});
    }

    const result = await setAppIcon(nextId);
    setBusyId(null);

    const chosen = APP_ICON_OPTIONS.find((item) => item.id === nextId) ?? APP_ICON_OPTIONS[0]!;
    if (!result.ok) {
      setStatusError(true);
      setStatusMessage(
        isZh
          ? `切换失败：${result.error ?? '未知错误'}`
          : `Failed to switch icon: ${result.error ?? 'Unknown error'}`,
      );
      return;
    }

    setActiveIcon(nextId);
    if (result.appliedNative) {
      setStatusMessage(
        isZh
          ? `已切换桌面图标为 ${chosen.code}，返回桌面约 1–3 秒刷新`
          : `Launcher icon set to ${chosen.code}. Returns to home screen in 1–3s.`,
      );
    } else if (Platform.OS === 'web') {
      setStatusMessage(
        isZh
          ? `已同步网页标签页图标为 ${chosen.code}（Android APK 支持切换手机桌面图标）`
          : `Synced browser tab icon to ${chosen.code} (Android APK switches launcher icon).`,
      );
    } else {
      setStatusMessage(
        isZh
          ? `已记录图标偏好 ${chosen.code}`
          : `Saved icon preference ${chosen.code}.`,
      );
    }
  };

  return (
    <View style={[surface.cardStyle, styles.card]}>
      <View style={styles.headerRow}>
        <Text style={[styles.eyebrow, { color: colors.textSecondary }]}>
          {isZh ? '桌面图标 · 4 款' : 'APP ICON · 4'}
        </Text>
        <Text style={[styles.activeMeta, { color: colors.accent }]}>
          {activeMeta.code} {isZh ? activeMeta.shortZh : activeMeta.shortEn}
        </Text>
      </View>

      <View style={styles.grid}>
        {APP_ICON_OPTIONS.map((option) => {
          const isActive = option.id === activeIcon;
          const isBusy = busyId === option.id;
          return (
            <Pressable
              key={option.id}
              accessibilityRole="button"
              accessibilityState={{ selected: isActive, busy: isBusy }}
              onPress={() => {
                void handleSelect(option.id);
              }}
              style={({ pressed }) => [
                styles.tile,
                {
                  backgroundColor: isActive
                    ? isZine
                      ? colors.accentSoft
                      : colors.surfaceMuted
                    : 'transparent',
                  borderColor: isActive
                    ? isZine
                      ? '#0D0D0D'
                      : colors.accent
                    : hairlineColor,
                  borderWidth: isActive ? 1.5 : StyleSheet.hairlineWidth,
                  borderRadius: tileRadius,
                  opacity: pressed || isBusy ? 0.72 : 1,
                },
              ]}
            >
              <View
                style={[
                  styles.artworkFrame,
                  {
                    borderColor:
                      theme.mode === 'dark'
                        ? 'rgba(255,255,255,0.16)'
                        : 'rgba(15,23,42,0.12)',
                  },
                ]}
              >
                <AppIconArtwork iconId={option.id} size={46} />
              </View>

              <View style={styles.codeRow}>
                <Text
                  style={[
                    styles.codeText,
                    {
                      color: isActive
                        ? isZine
                          ? colors.textPrimary
                          : colors.accent
                        : colors.textMuted,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                >
                  {option.code}
                </Text>
                {option.isDefault ? (
                  <Text
                    style={[
                      styles.defaultTag,
                      { color: colors.textMuted },
                    ]}
                  >
                    {isZh ? '默认' : 'DEF'}
                  </Text>
                ) : null}
              </View>

              <Text
                numberOfLines={1}
                style={[
                  styles.labelText,
                  {
                    color: colors.textPrimary,
                    fontWeight: isActive ? '700' : '500',
                  },
                ]}
              >
                {isZh ? option.shortZh : option.shortEn}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {statusMessage ? (
        <Text
          style={[
            styles.helperText,
            { color: statusError ? colors.danger : colors.textSecondary },
          ]}
        >
          {statusMessage}
        </Text>
      ) : (
        <Text style={[styles.helperText, { color: colors.textMuted }]}>
          {isNativeDynamicIconSupported()
            ? isZh
              ? '点选即刻切换系统桌面图标，无需重新安装（部分桌面需退回主屏刷新）'
              : 'Tap to switch your Android launcher icon instantly without reinstalling.'
            : isZh
              ? '网页端同步切换标签页图标；安装 Android APK 后可直接切换系统桌面图标'
              : 'Updates the browser tab icon on web; Android APK switches your home screen icon.'}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 12,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  eyebrow: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  activeMeta: {
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: '700',
  },
  grid: {
    flexDirection: 'row',
    gap: 8,
  },
  tile: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
    gap: 5,
  },
  artworkFrame: {
    width: 46,
    height: 46,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  codeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  codeText: {
    fontSize: 10,
    lineHeight: 12,
    fontWeight: '700',
  },
  defaultTag: {
    fontSize: 8.5,
    lineHeight: 11,
    fontWeight: '600',
  },
  labelText: {
    fontSize: 10.5,
    lineHeight: 13,
    textAlign: 'center',
  },
  helperText: {
    fontSize: 10.5,
    lineHeight: 14,
  },
});
