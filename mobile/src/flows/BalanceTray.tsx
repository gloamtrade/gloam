import { Image } from 'expo-image';
import { View } from 'react-native';

import { SmallAmount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { useActivity } from '@/activity';
import { holdings } from '@/data/mock';
import { usePalette } from '@/theme';

/** What makes up the private balance, and the way out. */
export function BalanceTray({ sealed, onClose, onCashOut }: { sealed: boolean; onClose: () => void; onCashOut: () => void }) {
  const p = usePalette();
  const { coinBalance } = useActivity();
  return (
    <Tray title="Private balance" stepKey="balance" onClose={onClose}>
      <View style={{ paddingTop: 12 }}>
        <View style={{ marginTop: 6 }}>
          {holdings.map((h, i) => (
            <View
              key={h.symbol}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 14,
                paddingVertical: 14,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: p.line,
              }}>
              <Image source={h.logo} style={{ width: 40, height: 40, borderRadius: 20 }} accessibilityLabel={h.symbol} />
              <View style={{ flex: 1 }}>
                <T size={16}>{h.name}</T>
                <T size={14} tone="soft">
                  On {h.network}
                </T>
              </View>
              <SmallAmount value={coinBalance(h.symbol)} sealed={sealed} />
            </View>
          ))}
        </View>
        <View style={{ marginTop: 10 }}>
          <Button label="Cash out" kind="secondary" onPress={onCashOut} />
        </View>
      </View>
    </Tray>
  );
}
