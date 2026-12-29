import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  Platform,
  StyleSheet,
  View,
  type KeyboardEvent,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

export interface KeyboardMetrics {
  visible: boolean;
  height: number;
  screenY: number;
}

/**
 * Tracks live software keyboard visibility and height across Android (including
 * Android 15/16 edge-to-edge & Modal dialogs) and iOS.
 */
export function useKeyboardMetrics(): KeyboardMetrics {
  const [metrics, setMetrics] = useState<KeyboardMetrics>({
    visible: false,
    height: 0,
    screenY: 0,
  });

  useEffect(() => {
    if (Platform.OS === 'web') return;

    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const onShow = (e: KeyboardEvent) => {
      const h = Math.max(0, Math.round(e.endCoordinates?.height ?? 0));
      const y = Math.round(e.endCoordinates?.screenY ?? 0);
      setMetrics({ visible: h > 0, height: h, screenY: y });
    };

    const onHide = () => {
      setMetrics({ visible: false, height: 0, screenY: 0 });
    };

    const showSub = Keyboard.addListener(showEvent, onShow);
    const hideSub = Keyboard.addListener(hideEvent, onHide);

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  return metrics;
}

export interface KeyboardSafeViewProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Extra breathing room (px) above the keyboard. Default: 0 */
  extraPadding?: number;
  /** True when wrapping a React Native <Modal> overlay */
  isModal?: boolean;
}

/**
 * Deterministic keyboard avoidance container for Android 13–16 (edge-to-edge & legacy adjustResize),
 * Android <Modal> dialogs, and iOS.
 *
 * Compares the container's outer layout height before vs. after the keyboard opens:
 * - If the OS already shrank the window via `adjustResize`, `osResizedBy ≈ keyboard.height` -> adds 0px (no double padding).
 * - If Android 15/16 edge-to-edge or a <Modal> Dialog did not shrink, `osResizedBy ≈ 0` -> adds `keyboard.height` padding so inputs & buttons always sit cleanly above the keyboard.
 */
export function KeyboardSafeView({
  children,
  style,
  extraPadding = 0,
}: KeyboardSafeViewProps): React.ReactElement {
  const keyboard = useKeyboardMetrics();
  const keyboardVisibleRef = useRef(false);
  const idleHeightRef = useRef(0);
  const currentHeightRef = useRef(0);
  const [insetBottom, setInsetBottom] = useState(0);

  keyboardVisibleRef.current = keyboard.visible;

  const recomputeInset = useCallback(
    (kbVisible: boolean, kbHeight: number) => {
      if (Platform.OS === 'web' || !kbVisible || kbHeight <= 0) {
        setInsetBottom(0);
        return;
      }

      if (Platform.OS === 'ios') {
        setInsetBottom(kbHeight + extraPadding);
        return;
      }

      const idleH = idleHeightRef.current;
      const curH = currentHeightRef.current;
      const osResizedBy = idleH > 0 && curH > 0 ? Math.max(0, idleH - curH) : 0;
      const remaining = Math.max(0, Math.round(kbHeight - osResizedBy));
      setInsetBottom(remaining > 0 ? remaining + extraPadding : 0);
    },
    [extraPadding],
  );

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const h = Math.round(event.nativeEvent.layout.height);
      if (h <= 0) return;
      currentHeightRef.current = h;
      if (!keyboardVisibleRef.current) {
        // Track full resting height when keyboard is closed (handles orientation / split-screen changes)
        idleHeightRef.current = h;
      } else if (keyboard.height > 0) {
        recomputeInset(true, keyboard.height);
      }
    },
    [keyboard.height, recomputeInset],
  );

  useEffect(() => {
    if (!keyboard.visible || keyboard.height <= 0) {
      setInsetBottom(0);
      return;
    }
    recomputeInset(true, keyboard.height);
    const timer = setTimeout(() => {
      recomputeInset(true, keyboard.height);
    }, 80);
    return () => clearTimeout(timer);
  }, [keyboard.visible, keyboard.height, recomputeInset]);

  const flattened = StyleSheet.flatten(style) ?? {};
  const basePaddingBottom =
    typeof flattened.paddingBottom === 'number'
      ? flattened.paddingBottom
      : typeof flattened.paddingVertical === 'number'
        ? flattened.paddingVertical
        : typeof flattened.padding === 'number'
          ? flattened.padding
          : 0;

  return (
    <View
      onLayout={handleLayout}
      style={[
        style,
        insetBottom > 0 ? { paddingBottom: basePaddingBottom + insetBottom } : null,
      ]}
    >
      {children}
    </View>
  );
}
