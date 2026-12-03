import * as Haptics from 'expo-haptics';
import { useMemo, useState } from 'react';
import { PanResponder, View } from 'react-native';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';

import { Icon } from '@/components/Icon';
import { T } from '@/components/T';
import { motion, usePalette } from '@/theme';

const H = 56;
const KNOB = 48;
const PAD = (H - KNOB) / 2;

/** "Slide to send" is an instruction for fingers; a screen reader names the action itself: "Send". */
function spoken(label: string) {
  const action = label.replace(/^slide to /i, '');
  return action.charAt(0).toUpperCase() + action.slice(1);
}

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
            x.set(withTiming(max, motion));
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setTimeout(onDone, 180);
          } else {
            x.set(withTiming(0, motion));
            if (g.dx > 12) shake.set(withSequence(withTiming(-5, { duration: 50 }), withTiming(5, { duration: 50 }), withTiming(0, { duration: 50 })));
          }
        },
        onPanResponderTerminate: () => {
          x.set(withTiming(0, motion));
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
      // A screen reader can't slide: it hears the action as a button ("Send, double-tap to confirm"),
      // and the double-tap is the deliberate second step the slide gives everyone else.
      accessible
      accessibilityRole="button"
      accessibilityLabel={spoken(label)}
      accessibilityHint="Double-tap to confirm"
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName !== 'activate' || done.get()) return;
        done.set(true);
        x.set(withTiming(max, motion));
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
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
