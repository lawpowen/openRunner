import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../store/AppContext';

export interface InfoTipButtonProps {
  title: string;
  items: readonly string[];
  accessibilityLabel?: string;
}

export function InfoTipButton({
  title,
  items,
  accessibilityLabel,
}: InfoTipButtonProps): React.ReactElement {
  const { theme } = useTheme();
  const { colors, surface } = theme;
  const [open, setOpen] = useState(false);

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? title}
        style={({ pressed }) => [
          styles.trigger,
          { opacity: pressed ? 0.55 : 0.85 },
        ]}
      >
        <Ionicons
          name="help-circle-outline"
          size={16}
          color={colors.textMuted}
        />
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <Pressable
          style={[styles.backdrop, { backgroundColor: colors.overlay }]}
          onPress={() => setOpen(false)}
        >
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[surface.cardStyle, styles.popover]}
          >
            <View style={styles.headerRow}>
              <Text style={[styles.title, { color: colors.textPrimary }]}>
                {title}
              </Text>
              <Pressable
                onPress={() => setOpen(false)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={18} color={colors.textMuted} />
              </Pressable>
            </View>

            <View style={styles.body}>
              {items.map((line, idx) => (
                <View key={idx} style={styles.itemRow}>
                  {items.length > 1 ? (
                    <Text style={[styles.bullet, { color: colors.textMuted }]}>
                      •
                    </Text>
                  ) : null}
                  <Text style={[styles.itemText, { color: colors.textSecondary }]}>
                    {line}
                  </Text>
                </View>
              ))}
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  trigger: {
    width: 26,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  popover: {
    width: '100%',
    maxWidth: 340,
    padding: 16,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '700',
    flex: 1,
  },
  body: {
    gap: 8,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  bullet: {
    fontSize: 13,
    lineHeight: 19,
  },
  itemText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '400',
  },
});
