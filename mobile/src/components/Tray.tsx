import { useState, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, FadeIn, FadeInRight, FadeOut, LinearTransition, SlideInDown, SlideOutDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/Icon';
import { useKeyboardHeight } from '@/components/useKeyboardLift';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

const morph = LinearTransition.springify().damping(30).stiffness(260);

/**
 * How a tray leaves. On iOS and Android the backdrop fades and the tray slides
 * down. On the web a nested exit fails to clean up and a lingering layer eats
 * the next tap, so there it simply goes.
 */
const web = Platform.OS === 'web';
const scrimOut = web ? undefined : FadeOut.duration(200);
const trayOut = web ? undefined : SlideOutDown.duration(240).easing(Easing.in(Easing.cubic));
/** A new step drifts in from the right as the tray resizes around it. */
const stepIn = FadeInRight.delay(60).duration(300).easing(Easing.out(Easing.cubic));

/**
 * A tray: one step of one action, floating over home so you never lose your
 * place. Each step has its own height, and the tray grows or shrinks between
 * them, so a change of step is always visible.
 */
export function Tray({
  title,
  stepKey,
  onClose,
  onBack,
  children,
  locked,
}: {
  title?: string;
  stepKey: string;
  onClose: () => void;
  onBack?: () => void;
  children: ReactNode;
  /** Work in progress (signing in, sealing a payment): no close button, and the backdrop ignores taps. */
  locked?: boolean;
}) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  // Above the keyboard when it is up; the layout spring below carries the tray there.
  const keyboard = useKeyboardHeight();
  const bottom = keyboard > 0 ? keyboard + 10 : Math.max(insets.bottom, 10);
  // Never taller than the screen above it: on a small phone with the keyboard up, the step scrolls inside.
  const { height: screen } = useWindowDimensions();
  const room = Math.max(160, screen - insets.top - 12 - bottom - 20 - 22 - 36);
  const [content, setContent] = useState(0);
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View entering={FadeIn.duration(200)} exiting={scrimOut} style={[StyleSheet.absoluteFill, { backgroundColor: p.scrim }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={locked ? undefined : onClose} accessibilityLabel="Close" disabled={locked} />
      </Animated.View>
      <Animated.View
        entering={SlideInDown.springify().damping(30).stiffness(240)}
        exiting={trayOut}
        layout={morph}
        style={{
          position: 'absolute',
          left: 10,
          right: 10,
          bottom,
          borderRadius: 34,
          backgroundColor: p.surfaceRaised,
          paddingHorizontal: 22,
          paddingTop: 20,
          paddingBottom: 22,
          overflow: 'hidden',
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: p.line,
        }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 36 }}>
          <Animated.View key={`t-${stepKey}`} entering={FadeIn.duration(220)}>
            <T size={18} weight="bold">
              {title ?? ''}
            </T>
          </Animated.View>
          {locked ? <View style={{ width: 36, height: 36 }} /> : (
          <Press
            onPress={onBack ?? onClose}
            haptic="select"
            accessibilityLabel={onBack ? 'Back' : 'Close'}
            style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={onBack ? 'back' : 'close'} size={18} color={p.textSoft} />
          </Press>
          )}
        </View>
        <ScrollView
          style={{ flexGrow: 0, maxHeight: room }}
          scrollEnabled={content > room}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          onContentSizeChange={(_, h) => setContent(h)}>
          <Animated.View key={stepKey} entering={stepIn}>
            {children}
          </Animated.View>
        </ScrollView>
      </Animated.View>
    </View>
  );
}
