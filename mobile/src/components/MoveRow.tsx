import { useWindowDimensions, View } from 'react-native';

import { SmallAmount, spokenAmount } from '@/components/Amount';
import { Icon, type IconName } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import type { Coin, Move } from '@/data/mock';
import { time, whenLabel } from '@/data/time';
import { Avatar } from '@/flows/SendFlow';
import { usePalette } from '@/theme';

export const KIND: Record<Move['kind'], { icon: IconName; sign?: '+' | '−'; verb: string }> = {
  in: { icon: 'down', sign: '+', verb: 'Received' },
  out: { icon: 'up', sign: '−', verb: 'Sent' },
  add: { icon: 'plus', sign: '+', verb: 'Added' },
  cashout: { icon: 'bank', sign: '−', verb: 'Cashed out' },
  // a swap moves value between coins: no sign, the amount is what came in
  swap: { icon: 'exchange', verb: 'Swapped' },
};

const FAMILY: Record<string, Coin> = { USDC: 'USDC', 'USDC.e': 'USDC', USDT: 'USDT', USDT0: 'USDT', USDG: 'USDG' };

/** The logo to show for a move's coin: none for a token the app has no logo for (EURC, ETH, pathUSD). */
export function moveCoin(m: Move): Coin | undefined {
  return m.symbol ? FAMILY[m.symbol] : m.coin;
}

/** What a row is called: the person, the link, or what happened. Adds and cash outs name the other end underneath. */
export function moveTitle(m: Move) {
  if (m.claimed) return `Claimed @${m.claimed}`;
  if (m.who.startsWith('@') || m.who === 'Claim link') return m.who;
  if (m.kind === 'cashout') return 'Cash out';
  if (m.kind === 'add') return 'Added';
  return m.who.replace(/^From /, '');
}

/** What a screen reader says for a payment: what happened, how much (or hidden), when, and its note. */
export function spokenMove(m: Move, sealed: boolean, when: string): string {
  const who = m.who.replace(/^(From|To) /, '');
  const what = m.claimed
    ? `Claimed by @${m.claimed}`
    : m.who === 'Claim link'
      ? m.kind === 'in'
        ? 'Claimed a link'
        : 'Sent as a claim link'
      : m.kind === 'in'
        ? `Received from ${who}`
        : m.kind === 'out'
          ? `Sent to ${who}`
          : m.kind === 'add'
            ? `Added from ${who}`
            : m.kind === 'cashout'
              ? `Cashed out to ${who}`
              : 'Swapped';
  const hidden = sealed || m.hiddenAmount;
  const coin = m.symbol ?? m.coin;
  const amount = hidden ? 'amount hidden' : `${spokenAmount(m.usd)}${coin ? ` ${coin}` : ''}`;
  return [what, amount, when, m.note].filter(Boolean).join(', ');
}

/** One line per payment: who (or what) first, then when. Tap for the receipt. */
export function MoveRow({ move, sealed, onPress, clock }: { move: Move; sealed: boolean; onPress?: () => void; /** Under a day header: show the time, not the day again. */ clock?: boolean }) {
  const p = usePalette();
  // At the accessibility text sizes the amount moves under the name, so neither gets cut short.
  const stack = useWindowDimensions().fontScale >= 1.3;
  const k = KIND[move.kind];
  const person = move.who.startsWith('@') && !move.claimed;
  const link = move.who === 'Claim link';
  const when = move.state === 'arriving' ? 'Arriving' : clock ? time(move.at) : whenLabel(move.at);
  const sub =
    move.kind === 'cashout'
      ? `${move.who.replace(/^To /, '')} · ${when}`
      : move.kind === 'add'
        ? `${move.who} · ${when}`
        : move.kind === 'swap' && move.gave
          ? `${sealed ? 'Hidden' : `${move.gave.amount} ${move.gave.symbol}`} · ${when}`
          : move.note
            ? `${when} · ${move.note}`
            : when;
  const dir: IconName = move.kind === 'swap' ? 'exchange' : move.kind === 'in' || move.kind === 'add' ? 'down' : 'up';
  return (
    <Press
      haptic="select"
      scaleTo={0.985}
      onPress={onPress}
      accessibilityLabel={spokenMove(move, sealed, when)}
      accessibilityHint="Opens the receipt"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 13 }}>
      <View>
        {person ? (
          <Avatar name={move.who.slice(1)} size={44} />
        ) : (
          <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={link ? 'link' : move.claimed ? 'person' : k.icon} size={20} color={p.text} />
          </View>
        )}
        <View style={{ position: 'absolute', right: -3, bottom: -3, width: 22, height: 22, borderRadius: 11, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: p.ink, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={dir} size={11} color={p.onInk} />
          </View>
        </View>
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <T size={16} weight="medium" numberOfLines={stack ? 2 : 1}>
          {moveTitle(move)}
        </T>
        <T size={14} tone="soft" numberOfLines={stack ? 3 : 1}>
          {sub}
        </T>
        {stack ? (
          <View style={{ alignSelf: 'flex-start', marginTop: 4 }}>
            <SmallAmount value={move.usd} sealed={sealed || move.hiddenAmount} sign={k.sign} coin={moveCoin(move)} />
          </View>
        ) : null}
      </View>
      {stack ? null : <SmallAmount value={move.usd} sealed={sealed || move.hiddenAmount} sign={k.sign} coin={moveCoin(move)} />}
    </Press>
  );
}
