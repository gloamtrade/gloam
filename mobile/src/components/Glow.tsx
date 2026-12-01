import { StyleSheet, View } from 'react-native';
import Svg, { Defs, Ellipse, RadialGradient, Stop } from 'react-native-svg';

import { useTheme } from '@/theme';

/**
 * Gloam's light: a soft green wash with a silver edge, the same glow as the
 * site and the films. It sits behind content, never under text it would hurt.
 */
export function Glow({ height = 420, strength = 1 }: { height?: number; strength?: number }) {
  const { scheme } = useTheme();
  const dark = scheme === 'dark';
  const g = dark ? 0.3 * strength : 0.32 * strength;
  const s = dark ? 0.08 * strength : 0.9 * strength;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { height }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <RadialGradient id="g1" cx="78%" cy="18%" rx="70%" ry="62%">
            <Stop offset="0" stopColor="#3E9A68" stopOpacity={g} />
            <Stop offset="0.55" stopColor="#3E9A68" stopOpacity={g * 0.35} />
            <Stop offset="1" stopColor="#3E9A68" stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id="g2" cx="12%" cy="4%" rx="60%" ry="50%">
            <Stop offset="0" stopColor={dark ? '#9FD3B5' : '#D7ECDF'} stopOpacity={s} />
            <Stop offset="1" stopColor={dark ? '#9FD3B5' : '#D7ECDF'} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Ellipse cx="78%" cy="18%" rx="80%" ry="70%" fill="url(#g1)" />
        <Ellipse cx="12%" cy="4%" rx="70%" ry="60%" fill="url(#g2)" />
      </Svg>
    </View>
  );
}
