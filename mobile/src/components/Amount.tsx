import { View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';

import { T } from '@/components/T';
import { Image } from 'expo-image';

import { coinLogo, usd, type Coin } from '@/data/mock';
import { ease, usePalette } from '@/theme';

/** What a screen reader says for an amount: one value, or "Hidden" while sealed. */
export function spokenAmount(value: number, sealed?: boolean, sign?: '+' | '−'): string {
  if (sealed) return 'Hidden';
  const { whole, cents } = usd(value);
  const lead = sign === '−' ? 'minus ' : sign === '+' ? 'plus ' : '';
  return lead + '$' + whole + '.' + cents;
}

/**
 * A dollar amount that can seal. Sealed, the figures give way to groups of
 * dots (Gloam's mark for "hidden"), so nobody reads it over your shoulder.
 */
export function Amount({
  value,
  size = 64,
  sealed,
  sign,
  weight = 'medium',
}: {
  value: number;
  size?: number;
  sealed?: boolean;
  sign?: '+' | '−';
  weight?: 'light' | 'regular' | 'medium' | 'bold';
}) {
  const p = usePalette();
  const { whole, cents } = usd(value);

  if (sealed) {
    const dot = Math.max(5, Math.round(size * 0.17));
    const groups = [4, 3];
    return (
      <View accessible accessibilityLabel="Hidden" style={{ height: size * 1.04, flexDirection: 'row', alignItems: 'center', gap: dot * 1.4 }}>
        {groups.map((n, g) => (
          <View key={g} style={{ flexDirection: 'row', gap: dot * 0.55 }}>
            {Array.from({ length: n }).map((_, i) => (
              <Animated.View
                key={i}
                entering={FadeIn.delay((g * 4 + i) * 18).duration(220).easing(ease)}
                style={{ width: dot, height: dot, borderRadius: dot, backgroundColor: p.text }}
              />
            ))}
          </View>
        ))}
      </View>
    );
  }

  return (
    <Animated.View
      accessible
      accessibilityLabel={spokenAmount(value, false, sign)}
      entering={FadeIn.duration(220)}
      exiting={FadeOut.duration(120)}
      style={{ flexDirection: 'row', alignItems: 'baseline' }}>
      <T size={size} weight={weight} tone="soft" tight tnum={false}>
        {sign ?? ''}$
      </T>
      <T size={size} weight={weight} tight tnum={false}>
        {whole}
      </T>
      <T size={size} weight={weight} tone="faint" tight tnum={false}>
        .{cents}
      </T>
    </Animated.View>
  );
}

/** The small inline form for list rows. */
export function SmallAmount({ value, sealed, sign, coin }: { value: number; sealed?: boolean; sign?: '+' | '−'; coin?: Coin }) {
  const p = usePalette();
  if (sealed) {
    return (
      <View accessible accessibilityLabel="Hidden" style={{ flexDirection: 'row', gap: 3 }}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={{ width: 4, height: 4, borderRadius: 4, backgroundColor: p.textFaint }} />
        ))}
      </View>
    );
  }
  const { whole, cents } = usd(value);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
      {coin ? <Image source={coinLogo[coin]} style={{ width: 18, height: 18, borderRadius: 9 }} accessibilityLabel={coin} /> : null}
      <T size={16} weight="medium" tone={sign === '+' ? 'text' : 'soft'}>
        {sign ?? ''}${whole}.{cents}
      </T>
    </View>
  );
}
