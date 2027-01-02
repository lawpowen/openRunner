import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '../../store/AppContext';

export interface ToggleSwitchProps {
  value: boolean;
  onValueChange?: (next: boolean) => void;
  /** When false, renders a pure View so it can sit inside a row Pressable without nested buttons on Web. */
  interactive?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
}

export function ToggleSwitch({
  value,
  onValueChange,
  interactive = true,
  disabled = false,
  accessibilityLabel,
}: ToggleSwitchProps): React.ReactElement {
  const { theme } = useTheme();
  const { colors, mode } = theme;

  const trackBg = value
    ? colors.accent
    : mode === 'dark'
      ? 'rgba(255,255,255,0.14)'
      : 'rgba(15,23,42,0.12)';

  const trackBorder = value
    ? 'transparent'
    : mode === 'dark'
      ? 'rgba(255,255,255,0.18)'
      : 'rgba(15,23,42,0.16)';

  const thumbColor = value ? colors.accentText : '#FFFFFF';

  const track = (
    <View
      style={[
        styles.track,
        {
          backgroundColor: trackBg,
          borderColor: trackBorder,
          borderWidth: value ? 0 : StyleSheet.hairlineWidth,
          justifyContent: value ? 'flex-end' : 'flex-start',
          opacity: disabled ? 0.45 : 1,
        },
      ]}
    >
      <View
        style={[
          styles.thumb,
          {
            backgroundColor: thumbColor,
            shadowColor: '#000000',
            shadowOpacity: mode === 'dark' ? 0.3 : 0.14,
            shadowRadius: 3,
            shadowOffset: { width: 0, height: 1 },
            elevation: 2,
          },
        ]}
      />
    </View>
  );

  if (!interactive || !onValueChange) {
    return track;
  }

  return (
    <Pressable
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      hitSlop={8}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
    >
      {track}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    width: 44,
    height: 24,
    borderRadius: 12,
    padding: 2,
    flexDirection: 'row',
    alignItems: 'center',
  },
  thumb: {
    width: 20,
    height: 20,
    borderRadius: 10,
  },
});
