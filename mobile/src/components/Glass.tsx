import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { usePalette, useTheme } from '@/theme';

const LIQUID = Platform.OS === 'ios' && isLiquidGlassAvailable();

/**
 * Apple's Liquid Glass (iOS 26 and later) behind the floating tab bar; a quiet
 * solid surface everywhere else. Glass is for the navigation layer only: on
 * content (Home's buttons, the eye) it went milky in light mode, so those use
 * the plain surface fill. Fills its parent, so put it first in a rounded,
 * clipped container.
 */
export function GlassFill({ radius, interactive }: { radius: number; interactive?: boolean }) {
  const p = usePalette();
  const { scheme } = useTheme();
  const style: StyleProp<ViewStyle> = [StyleSheet.absoluteFill, { borderRadius: radius }];
  if (LIQUID) return <GlassView style={style} isInteractive={interactive} colorScheme={scheme} />;
  return <View style={[style, { backgroundColor: p.surface }]} />;
}
