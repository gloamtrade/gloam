import { Image } from 'expo-image';
import { View } from 'react-native';

import { SmallAmount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { useActivity } from '@/activity';
import { coinLogo, holdings } from '@/data/mock';
import { WEB_TOOLS } from '@/data/flags';
import { MONEY_LIVE } from '@/data/mode';
import { networkNamed } from '@/data/networks';
import { coinFamily } from '@/money/history';
import { useMoney } from '@/money/MoneyProvider';
import { usePalette } from '@/theme';

type Row = { key: string; symbol: string; name: string; network: string; logo: number | undefined; usd: number };

/** What the private balance holds, one row per coin and network: the real balance with money live, the sample otherwise. */
function useRows(): Row[] {
  const money = useMoney();
  const { coinBalance } = useActivity();
  if (MONEY_LIVE) {
    return money.holdings
      .filter((h) => h.usd > 0)
      .sort((a, b) => b.usd - a.usd)
      .map((h) => {
        const fam = coinFamily(h.symbol);
        return { key: `${h.network}:${h.symbol}`, symbol: h.symbol, name: h.symbol, network: h.network, logo: fam ? coinLogo[fam] : undefined, usd: h.usd };
      });
  }
  return holdings.map((h) => ({ key: h.symbol, symbol: h.symbol, name: h.name, network: h.network, logo: h.logo, usd: coinBalance(h.symbol) }));
}

/** What makes up the private balance, and the way out. */
export function BalanceTray({ sealed, onClose, onCashOut, onSwap, onProve }: { sealed: boolean; onClose: () => void; onCashOut: () => void; onSwap?: () => void; onProve?: () => void }) {
  const p = usePalette();
  const rows = useRows();
  const { swapCoins, proveFunds } = useMoney();
  // Private swaps with real money only (the sample has none).
  const canSwap = MONEY_LIVE && WEB_TOOLS && Boolean(swapCoins) && Boolean(onSwap);
  return (
    <Tray title="Private balance" stepKey="balance" onClose={onClose}>
      <View style={{ paddingTop: 12 }}>
        <View style={{ marginTop: 6 }}>
          {rows.length === 0 ? (
            <T size={14} tone="soft" style={{ paddingVertical: 14 }}>
              Nothing private yet. Add money and it shows here.
            </T>
          ) : null}
          {rows.map((h, i) => (
            <View
              key={h.key}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 14,
                paddingVertical: 14,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: p.line,
              }}>
              <View>
                {h.logo ? (
                  <Image source={h.logo} style={{ width: 40, height: 40, borderRadius: 20 }} accessibilityLabel={h.symbol} />
                ) : (
                  <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
                    <T size={12} weight="medium">
                      {h.symbol.slice(0, 4)}
                    </T>
                  </View>
                )}
                <Image source={networkNamed(h.network).logo} style={{ position: 'absolute', right: -3, bottom: -3, width: 16, height: 16, borderRadius: 5, borderWidth: 1.5, borderColor: p.bg }} />
              </View>
              <View style={{ flex: 1 }}>
                <T size={16}>{h.name}</T>
                <T size={14} tone="soft">
                  On {h.network}
                </T>
              </View>
              <SmallAmount value={h.usd} sealed={sealed} />
            </View>
          ))}
        </View>
        <View style={{ marginTop: 10, flexDirection: 'row', gap: 10 }}>
          {rows.length > 0 && canSwap ? <Button label="Swap" kind="secondary" icon="exchange" flex onPress={onSwap!} /> : null}
          {rows.length > 0 ? <Button label="Cash out" kind="secondary" flex={canSwap} onPress={onCashOut} /> : null}
        </View>
        {rows.length > 0 && MONEY_LIVE && WEB_TOOLS && proveFunds && onProve ? (
          <View style={{ marginTop: 4 }}>
            <Button label="Prove your balance" kind="quiet" icon="seal" onPress={onProve} />
          </View>
        ) : null}
      </View>
    </Tray>
  );
}
