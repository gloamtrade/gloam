import { Text, type TextProps, type TextStyle } from 'react-native';

import { font, usePalette } from '@/theme';

type Tone = 'text' | 'soft' | 'faint' | 'seal' | 'onInk' | 'danger';
type Weight = 'light' | 'regular' | 'medium' | 'bold';

export function T({
  size = 16,
  weight = 'regular',
  tone = 'text',
  tight,
  tnum = true,
  style,
  ...rest
}: TextProps & { size?: number; weight?: Weight; tone?: Tone; tight?: boolean; tnum?: boolean }) {
  const p = usePalette();
  const color = {
    text: p.text,
    soft: p.textSoft,
    faint: p.textFaint,
    seal: p.sealText,
    onInk: p.onInk,
    danger: p.danger,
  }[tone];
  const base: TextStyle = {
    fontFamily: font[weight],
    fontSize: size,
    color,
    letterSpacing: size >= 32 ? -size * 0.035 : size >= 20 ? -0.3 : 0,
    lineHeight: tight ? size * 1.04 : size * 1.35,
    fontVariant: tnum ? ['tabular-nums'] : [],
  };
  // Follows the phone's text size, but big type (balances, titles) is already large and grows less, so nothing clips.
  const cap = size >= 40 ? 1.15 : size >= 24 ? 1.3 : 1.5;
  return <Text maxFontSizeMultiplier={cap} {...rest} style={[base, style]} />;
}
