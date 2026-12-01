import { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withRepeat, withTiming, ZoomIn } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { Icon } from '@/components/Icon';
import { usePalette } from '@/theme';

/**
 * The seal: two green rings turning against each other while a payment is
 * sealed (the proof is made on the phone). When it lands, the rings close
 * into a check.
 */
export function Seal({ done, size = 88 }: { done: boolean; size?: number }) {
  const p = usePalette();
  const a = useSharedValue(0);
  const b = useSharedValue(0);
  useEffect(() => {
    a.value = withRepeat(withTiming(360, { duration: 1800, easing: Easing.linear }), -1);
    b.value = withRepeat(withTiming(-360, { duration: 2600, easing: Easing.linear }), -1);
  }, [a, b]);
  const ra = useAnimatedStyle(() => ({ transform: [{ rotate: `${a.value}deg` }] }));
  const rb = useAnimatedStyle(() => ({ transform: [{ rotate: `${b.value}deg` }] }));
  const r1 = size / 2 - 3;
  const r2 = size / 2 - 16;

  if (done) {
    return (
      <Animated.View
        entering={ZoomIn.springify().damping(14)}
        style={{ width: size, height: size, borderRadius: size, backgroundColor: p.seal, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="check" size={size * 0.42} color="#FFFFFF" />
      </Animated.View>
    );
  }
  return (
    <Animated.View entering={FadeIn} style={{ width: size, height: size }}>
      <Animated.View style={[{ position: 'absolute', width: size, height: size }, ra]}>
        <Svg width={size} height={size}>
          <Circle cx={size / 2} cy={size / 2} r={r1} stroke={p.seal} strokeWidth={3} fill="none" strokeDasharray={`${r1 * 4.2} ${r1 * 2.1}`} strokeLinecap="round" />
        </Svg>
      </Animated.View>
      <Animated.View style={[{ position: 'absolute', width: size, height: size }, rb]}>
        <Svg width={size} height={size}>
          <Circle cx={size / 2} cy={size / 2} r={r2} stroke={p.seal} strokeOpacity={0.55} strokeWidth={3} fill="none" strokeDasharray={`${r2 * 2.6} ${r2 * 3.7}`} strokeLinecap="round" />
        </Svg>
      </Animated.View>
      <View style={{ position: 'absolute', left: size / 2 - 5, top: size / 2 - 5, width: 10, height: 10, borderRadius: 5, backgroundColor: p.seal }} />
    </Animated.View>
  );
}
