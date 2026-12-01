import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { Easing, FadeIn, FadeInRight, FadeOut, LinearTransition, SlideInDown, SlideOutDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

const morph = LinearTransition.springify().damping(30).stiffness(260);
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
}: {
  title?: string;
  stepKey: string;
  onClose: () => void;
  onBack?: () => void;
  children: ReactNode;
}) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(200)} style={[StyleSheet.absoluteFill, { backgroundColor: p.scrim }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
      </Animated.View>
      <Animated.View
        entering={SlideInDown.springify().damping(30).stiffness(240)}
        exiting={SlideOutDown.duration(240).easing(Easing.in(Easing.cubic))}
        layout={morph}
        style={{
          position: 'absolute',
          left: 10,
          right: 10,
          bottom: Math.max(insets.bottom, 10),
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
          <Animated.View key={`t-${stepKey}`} entering={FadeIn.duration(180)} exiting={FadeOut.duration(90)}>
            <T size={18} weight="bold">
              {title ?? ''}
            </T>
          </Animated.View>
          <Press
            onPress={onBack ?? onClose}
            haptic="select"
            accessibilityLabel={onBack ? 'Back' : 'Close'}
            style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={onBack ? 'back' : 'close'} size={18} color={p.textSoft} />
          </Press>
        </View>
        <Animated.View key={stepKey} entering={stepIn} exiting={FadeOut.duration(80)} layout={morph}>
          {children}
        </Animated.View>
      </Animated.View>
    </View>
  );
}
