import { useEffect, useState } from 'react';
import { View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming, type SharedValue } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { T } from '@/components/T';
import { usePalette } from '@/theme';

/**
 * Loaders, picked by how long the wait is:
 *  - under half a second: nothing;
 *  - a second or two (a proof being made on the phone): DotMatrix;
 *  - minutes (money crossing chains): Orbit with an Elapsed clock.
 */

function MatrixDot({ t, i, j, n, size, on, off }: { t: SharedValue<number>; i: number; j: number; n: number; size: number; on: string; off: string }) {
  const c = (n - 1) / 2;
  const d = Math.hypot(i - c, j - c) / Math.hypot(c, c); // 0 at centre, 1 at the corners
  const s = useAnimatedStyle(() => {
    const phase = (t.value - d * 0.55 + 1) % 1;
    const lit = phase < 0.28 ? Math.sin((phase / 0.28) * Math.PI) : 0;
    return { opacity: 0.18 + lit * 0.82, transform: [{ scale: 0.7 + lit * 0.35 }], backgroundColor: lit > 0.5 ? on : off };
  });
  return <Animated.View style={[{ width: size, height: size, borderRadius: size }, s]} />;
}

/** A 5 x 5 grid of dots with a ripple running out from the centre: Gloam's dots, at work. */
export function DotMatrix({ size = 88, n = 5, tone = 'seal', period = 1300 }: { size?: number; n?: number; tone?: 'seal' | 'ink'; period?: number }) {
  const p = usePalette();
  const N = n;
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withRepeat(withTiming(1, { duration: period, easing: Easing.linear }), -1);
  }, [t, period]);
  const dot = size / (N * 1.9);
  const gap = (size - dot * N) / (N - 1);
  return (
    <View style={{ width: size, height: size, gap }}>
      {Array.from({ length: N }).map((_, i) => (
        <View key={i} style={{ flexDirection: 'row', gap }}>
          {Array.from({ length: N }).map((__, j) => (
            <MatrixDot key={j} t={t} i={i} j={j} n={N} size={dot} on={tone === 'seal' ? p.seal : p.text} off={p.text} />
          ))}
        </View>
      ))}
    </View>
  );
}

/** A thin ring with one dot travelling round it. For waits measured in minutes. */
export function Orbit({ size = 40 }: { size?: number }) {
  const p = usePalette();
  const r = useSharedValue(0);
  useEffect(() => {
    r.value = withRepeat(withTiming(360, { duration: 1600, easing: Easing.inOut(Easing.cubic) }), -1);
  }, [r]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${r.value}deg` }] }));
  const rad = size / 2 - 3;
  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size} style={{ position: 'absolute' }}>
        <Circle cx={size / 2} cy={size / 2} r={rad} stroke={p.line} strokeWidth={1.5} fill="none" />
      </Svg>
      <Animated.View style={[{ position: 'absolute', width: size, height: size }, spin]}>
        <View style={{ position: 'absolute', left: size / 2 - 3.5, top: 0, width: 7, height: 7, borderRadius: 4, backgroundColor: p.seal }} />
      </Animated.View>
    </View>
  );
}

/** Time since a wait began, ticking once a second, so a long wait never looks stuck. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <T size={14} tone="soft">
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </T>
  );
}
