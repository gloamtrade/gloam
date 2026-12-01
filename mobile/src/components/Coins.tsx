import { Image } from 'expo-image';
import { View } from 'react-native';

import { coinLogo, type Coin } from '@/data/mock';
import { usePalette } from '@/theme';

/** Stablecoin logos, overlapping a little, wherever money is named. */
export function CoinStack({ coins = ['USDC', 'USDT', 'USDG'], size = 20 }: { coins?: Coin[]; size?: number }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row' }}>
      {coins.map((c, i) => (
        <Image
          key={c}
          source={coinLogo[c]}
          accessibilityLabel={c}
          style={{ width: size, height: size, borderRadius: size / 2, marginLeft: i === 0 ? 0 : -size * 0.3, borderWidth: 1.5, borderColor: p.surfaceRaised }}
        />
      ))}
    </View>
  );
}
