import * as Haptics from 'expo-haptics';
import { useEffect } from 'react';
import { View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';

import { usePalette } from '@/theme';

/**
 * The seal: two green rings turning against each other while a payment is
 * sealed (the proof is made on the phone). When it lands, the success mark.
 */
export function Seal({ done, size = 88, haptic = true }: { done: boolean; size?: number; haptic?: boolean }) {
  const p = usePalette();
  const a = useSharedValue(0);
  const b = useSharedValue(0);
  useEffect(() => {
    if (done) return;
    a.set(withRepeat(withTiming(360, { duration: 1800, easing: Easing.linear }), -1));
    b.set(withRepeat(withTiming(-360, { duration: 2600, easing: Easing.linear }), -1));
  }, [a, b, done]);
  const ra = useAnimatedStyle(() => ({ transform: [{ rotate: `${a.value}deg` }] }));
  const rb = useAnimatedStyle(() => ({ transform: [{ rotate: `${b.value}deg` }] }));
  const r1 = size / 2 - 3;
  const r2 = size / 2 - 16;

  if (done) return <SuccessMark size={size} haptic={haptic} />;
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

const APath = Animated.createAnimatedComponent(Path);

/** The check, on a 100 grid: short leg 19.8 + long leg 38.9. Its box centres a touch low, which reads as centred. */
const CHECK = 'M30.5 51.5 L44.5 65.5 L71 38';
const CHECK_LEN = 60;

/**
 * The success mark. The disc springs in, the check draws itself, one ring
 * goes out and is gone; the haptic lands as the stroke ends. Reduce Motion
 * shows the finished mark. tone "plain" is the neutral version for a step
 * that worked but moved no money.
 */
export function SuccessMark({ size = 76, tone = 'seal', haptic = false }: { size?: number; tone?: 'seal' | 'plain'; haptic?: boolean }) {
  const p = usePalette();
  const still = useReducedMotion();
  const disc = useSharedValue(still ? 1 : 0);
  const draw = useSharedValue(still ? 1 : 0);
  const ring = useSharedValue(still ? 1 : 0);
  const fill = tone === 'seal' ? p.seal : p.surface;
  const ink = tone === 'seal' ? '#FFFFFF' : p.text;

  useEffect(() => {
    if (still) {
      if (haptic) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      return;
    }
    disc.set(withSpring(1, { damping: 13, stiffness: 260, mass: 0.9 }));
    ring.set(withDelay(120, withTiming(1, { duration: 720, easing: Easing.out(Easing.cubic) })));
    draw.set(withDelay(200, withTiming(1, { duration: 340, easing: Easing.bezier(0.6, 0, 0.3, 1) })));
    if (!haptic) return;
    const t = setTimeout(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success), 480);
    return () => clearTimeout(t);
    // Plays once, when the mark first shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const discStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, disc.value * 3),
    transform: [{ scale: 0.45 + 0.55 * disc.value }],
  }));
  const ringStyle = useAnimatedStyle(() => ({
    opacity: ring.value <= 0 || ring.value >= 1 ? 0 : 0.35 * (1 - ring.value),
    transform: [{ scale: 1 + 0.55 * ring.value }],
  }));
  const stroke = useAnimatedProps(() => ({ strokeDashoffset: CHECK_LEN * (1 - draw.value), strokeOpacity: draw.value > 0.02 ? 1 : 0 }));

  return (
    <View style={{ width: size, height: size }} accessible accessibilityRole="image" accessibilityLabel="Done">
      {tone === 'seal' ? (
        <Animated.View
          pointerEvents="none"
          style={[{ position: 'absolute', width: size, height: size, borderRadius: size / 2, borderWidth: 1.5, borderColor: fill }, ringStyle]}
        />
      ) : null}
      <Animated.View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: fill }, discStyle]}>
        <Svg width={size} height={size} viewBox="0 0 100 100">
          <APath
            d={CHECK}
            stroke={ink}
            strokeWidth={7.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
            strokeDasharray={CHECK_LEN}
            animatedProps={stroke}
          />
        </Svg>
      </Animated.View>
    </View>
  );
}
