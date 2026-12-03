import * as Haptics from 'expo-haptics';
import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { quick } from '@/theme';

const APressable = Animated.createAnimatedComponent(Pressable);

/** A pressable that gives a little under the finger, with a light tap. */
export function Press({
  style,
  onPress,
  haptic = 'light',
  scaleTo = 0.97,
  ...rest
}: Omit<PressableProps, 'style'> & {
  style?: StyleProp<ViewStyle>;
  haptic?: 'light' | 'select' | 'none';
  scaleTo?: number;
}) {
  const s = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return (
    <APressable
      accessibilityRole="button"
      {...rest}
      onPressIn={(e) => {
        s.set(withTiming(scaleTo, quick));
        rest.onPressIn?.(e);
      }}
      onPressOut={(e) => {
        s.set(withTiming(1, quick));
        rest.onPressOut?.(e);
      }}
      onPress={(e) => {
        if (haptic === 'light') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        if (haptic === 'select') Haptics.selectionAsync();
        onPress?.(e);
      }}
      style={[style, anim]}
    />
  );
}
