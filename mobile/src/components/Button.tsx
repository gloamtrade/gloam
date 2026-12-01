import * as Haptics from 'expo-haptics';
import { useRef, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming, Easing } from 'react-native-reanimated';

import { GlassFill, hasLiquidGlass } from '@/components/Glass';
import { Icon, type IconName } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { spring, usePalette } from '@/theme';

export function Button({
  label,
  onPress,
  kind = 'primary',
  icon,
  leading,
  flex,
  glass,
}: {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'quiet';
  icon?: IconName;
  leading?: ReactNode;
  flex?: boolean;
  glass?: boolean;
}) {
  const p = usePalette();
  const onGlass = glass && hasLiquidGlass;
  const bg = onGlass ? 'transparent' : kind === 'primary' ? p.ink : kind === 'secondary' ? p.surface : 'transparent';
  const tone = kind === 'primary' ? 'onInk' : 'text';
  return (
    <Press
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        flex: flex ? 1 : undefined,
        height: 56,
        borderRadius: 28,
        backgroundColor: bg,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingHorizontal: 22,
        overflow: onGlass ? 'hidden' : undefined,
      }}>
      {onGlass ? <GlassFill radius={28} interactive /> : null}
      {leading || icon ? <View>{leading ?? (icon ? <Icon name={icon} size={20} color={kind === 'primary' ? p.onInk : p.text} /> : null)}</View> : null}
      <T size={17} weight="medium" tone={tone}>
        {label}
      </T>
    </Press>
  );
}

const HOLD_MS = 480;

function HoldLabel({ label, color, seal }: { label: string; color: string; seal: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
      <Icon name="seal" size={18} color={seal} />
      <T size={17} weight="medium" style={{ color }}>
        {label}
      </T>
    </View>
  );
}

/**
 * Hold to confirm. Ink fills the button while the finger stays down; let go
 * early and it drains back. A full hold sends, with a success tap.
 */
export function HoldButton({ label, onDone }: { label: string; onDone: () => void }) {
  const p = usePalette();
  const fill = useSharedValue(0);
  const scale = useSharedValue(1);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const width = useSharedValue(0);

  const fillStyle = useAnimatedStyle(() => ({ width: fill.value * width.value }));
  const press = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const labelW = useAnimatedStyle(() => ({ width: width.value }));

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onLayout={(e) => (width.value = e.nativeEvent.layout.width)}
      onPressIn={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        scale.value = withSpring(0.97, spring);
        fill.value = withTiming(1, { duration: HOLD_MS, easing: Easing.out(Easing.quad) });
        timer.current = setTimeout(() => {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          scale.value = withSpring(1, spring);
          onDone();
        }, HOLD_MS);
      }}
      onPressOut={() => {
        if (timer.current) clearTimeout(timer.current);
        scale.value = withSpring(1, spring);
        fill.value = withTiming(0, { duration: 220 });
      }}>
      <Animated.View style={[{ height: 56, borderRadius: 28, backgroundColor: p.surface, overflow: 'hidden', justifyContent: 'center' }, press]}>
        <HoldLabel label={label} color={p.text} seal={p.seal} />
        <Animated.View style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: p.ink, overflow: 'hidden' }, fillStyle]}>
          <Animated.View style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, justifyContent: 'center' }, labelW]}>
            <HoldLabel label={label} color={p.onInk} seal={p.seal} />
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
}
