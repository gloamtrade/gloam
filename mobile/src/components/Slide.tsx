import * as Haptics from 'expo-haptics';
import { useMemo, useState } from 'react';
import { PanResponder, View } from 'react-native';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';

import { Icon } from '@/components/Icon';
import { T } from '@/components/T';
import { spring, usePalette } from '@/theme';

const H = 56;
const KNOB = 48;
const PAD = (H - KNOB) / 2;

/**
 * Slide to confirm. The knob follows the finger and ink fills the track behind
 * it; past the end it locks with a success tap. Let go early and it springs
 * back. Harder to trigger by accident than a tap, and it gives a beat to look
 * at the amount once more.
 */
export function SlideToConfirm({ label, onDone }: { label: string; onDone: () => void }) {
  const p = usePalette();
  const x = useSharedValue(0);
  const shake = useSharedValue(0);
  const [w, setW] = useState(0);
  const max = Math.max(1, w - KNOB - PAD * 2);
  // Shared values, not refs: read inside the pan callbacks without touching render.
  const done = useSharedValue(false);
  const crossed = useSharedValue(false);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !done.get(),
        onMoveShouldSetPanResponder: () => !done.get(),
        onPanResponderGrant: () => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          crossed.set(false);
        },
        onPanResponderMove: (_, g) => {
          const v = Math.min(max, Math.max(0, g.dx));
          x.set(v);
          const past = v > max * 0.9;
          if (past !== crossed.get()) {
            crossed.set(past);
            Haptics.selectionAsync();
          }
        },
        onPanResponderRelease: (_, g) => {
          if (g.dx > max * 0.9) {
            done.set(true);
            x.set(withSpring(max, spring));
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setTimeout(onDone, 180);
          } else {
            x.set(withSpring(0, spring));
            if (g.dx > 12) shake.set(withSequence(withTiming(-5, { duration: 50 }), withTiming(5, { duration: 50 }), withTiming(0, { duration: 50 })));
          }
        },
        onPanResponderTerminate: () => {
          x.set(withSpring(0, spring));
        },
      }),
    [max, onDone, x, shake, done, crossed],
  );

  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: x.value + shake.value }] }));
  const fill = useAnimatedStyle(() => ({ width: x.value + KNOB + PAD }));
  const text = useAnimatedStyle(() => ({ opacity: interpolate(x.value, [0, max * 0.5], [1, 0], 'clamp') }));

  return (
    <View
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={() => {
        done.set(true);
        onDone();
      }}
      style={{ height: H, borderRadius: H / 2, backgroundColor: p.surface, justifyContent: 'center', overflow: 'hidden' }}>
      <Animated.View style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: H / 2, backgroundColor: p.sealSoft }, fill]} />
      <Animated.View style={[{ position: 'absolute', left: 0, right: 0, alignItems: 'center' }, text]} pointerEvents="none">
        <T size={16} weight="medium" tone="soft">
          {label}
        </T>
      </Animated.View>
      <Animated.View
        {...responder.panHandlers}
        style={[
          {
            position: 'absolute',
            left: PAD,
            width: KNOB,
            height: KNOB,
            borderRadius: KNOB / 2,
            backgroundColor: p.ink,
            alignItems: 'center',
            justifyContent: 'center',
          },
          knob,
        ]}>
        <Icon name="chevron" size={20} color={p.onInk} />
      </Animated.View>
    </View>
  );
}
