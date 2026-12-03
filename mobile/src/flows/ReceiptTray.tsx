import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState, type ReactNode } from 'react';
import { Share, View } from 'react-native';

import { Amount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { Icon, type IconName } from '@/components/Icon';
import { DotMatrix, Orbit } from '@/components/Loaders';
import { KIND, moveCoin } from '@/components/MoveRow';
import { MONEY_LIVE } from '@/data/mode';
import { ProvePanel } from '@/flows/ProvePanel';
import { SentLinkPanel } from '@/flows/SentLinkPanel';
import { Press } from '@/components/Press';
import { Seal } from '@/components/Sealing';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { coinLogo, proofLinkFor, type Move } from '@/data/mock';
import { COIN_NETWORK, NETWORKS } from '@/data/networks';
import { fullDate, receiptNo } from '@/data/time';
import { cashOutFee, CASH_OUT_FEE_PERCENT } from '@/data/fees';
import { usd } from '@/data/mock';
import { Avatar } from '@/flows/SendFlow';
import { usePalette } from '@/theme';

type Step = 'receipt' | 'prove' | 'proving' | 'proved';

/** Only a payment between two people (or a link) can be proved; adds and cash outs are on the chain already. */
export function canProve(m: Move) {
  return (m.kind === 'in' || m.kind === 'out') && m.state !== 'arriving' && !m.claimed;
}

/** Who paid is never known for a payment the backup holds (the payer is private too). */
const UNKNOWN_PAYER = 'Private payment';

function headline(m: Move) {
  if (m.state === 'arriving' && m.who === UNKNOWN_PAYER) return 'A private payment on its way';
  if (m.state === 'arriving' && m.kind === 'swap') return m.who === 'Name claim refund' ? 'A name claim refund on its way' : 'A swap refund on its way';
  if (m.claimed) return `Claimed @${m.claimed}`;
  if (m.state === 'arriving') return `Arriving ${m.who.replace(/^From /, 'from ')}`;
  if (m.who === 'Claim link') return 'Sent as a claim link';
  if (m.kind === 'in' && m.who === UNKNOWN_PAYER) return 'Received privately';
  if (m.kind === 'in') return `Received from ${m.who}`;
  if (m.kind === 'out') return `Sent to ${m.who}`;
  if (m.kind === 'add') return `Added ${m.who.replace(/^From /, 'from ')}`;
  if (m.kind === 'swap') return m.who === 'Swap refunded' ? 'Swap refunded' : `Swapped ${m.who}`;
  return `Cashed out ${m.who.replace(/^To /, 'to ')}`;
}

/** What the badge can honestly say: payments between people are private; an add is private once in; a cash out is simply done. */
const BADGE: Record<Move['kind'], string> = { in: 'Private', out: 'Private', add: 'Private now', cashout: 'Done', swap: 'Private' };

function whoSees(m: Move) {
  if (m.state === 'arriving' && m.who === UNKNOWN_PAYER) return 'It counts once it is secured. Open gloam.trade to secure it.';
  if (m.state === 'arriving' && m.kind === 'swap') return "It didn't go through, so your money comes back privately. It counts once it lands.";
  if (m.claimed) return 'Nobody can see which wallet paid for it. The name and who holds it are public, like any name.';
  if (m.who === 'Claim link') return 'Only you and whoever opened the link can see it.';
  if (m.kind === 'in' && m.who === UNKNOWN_PAYER) return 'Only you and whoever paid you can see this payment.';
  if (m.kind === 'in' || m.kind === 'out') return `Only you and ${m.who} can see this payment.`;
  if (m.kind === 'add') return 'The deposit into Gloam is public. Where it went after is not.';
  // SDK SWAP_PUBLIC
  if (m.kind === 'swap') return 'Nobody can see it was you. The coins and amounts are public, like any trade on the exchange it goes through.';
  return 'The amount and the address are public. That it came from you is not.';
}

/**
 * A receipt for one payment, and a way to prove it to someone else: a link
 * that shows that payment and nothing more.
 */
export function ReceiptTray({ move, sealed, onClose }: { move: Move; sealed: boolean; onClose: () => void }) {
  const p = usePalette();
  const [step, setStep] = useState<Step>('receipt');
  const [copied, setCopied] = useState<'ref' | 'link' | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const k = KIND[move.kind];
  const net = NETWORKS.find((n) => n.name === (move.network ?? COIN_NETWORK[move.coin]));
  const logo = moveCoin(move);
  const ref = receiptNo(move.id);
  const link = proofLinkFor(move);
  const person = move.who.startsWith('@') && !move.claimed;

  useEffect(() => {
    if (step !== 'proving') return;
    const t = setTimeout(() => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setStep('proved');
    }, 2600);
    return () => clearTimeout(t);
  }, [step]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async (what: 'ref' | 'link') => {
    await Clipboard.setStringAsync(what === 'ref' ? ref : link);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopied(what);
  };

  if (step === 'prove') {
    return (
      <Tray title="Prove this payment" stepKey="prove" onClose={onClose} onBack={() => setStep('receipt')}>
        <View style={{ paddingTop: 10, gap: 16 }}>
          <T size={14} tone="soft">
            Make a link that proves this one payment. Anyone can check it, no account needed.
          </T>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {/* What gloam.trade/verify shows for a proof of payment: that it was made, not who made it or got it. */}
            <List title="They see" icon="eye" items={['The amount', 'The date', 'The network']} />
            <List title="They never see" icon="eyeOff" items={['Who paid or got it', 'Your balance', 'Other payments']} />
          </View>
          <T size={12} tone="faint">
            {"Once you share it, it can't be taken back."}
          </T>
          <Button label="Make the proof" onPress={() => setStep('proving')} />
        </View>
      </Tray>
    );
  }

  if (step === 'proving') {
    return (
      <Tray title="" stepKey="proving" onClose={onClose} locked>
        <View style={{ alignItems: 'center', paddingVertical: 26, gap: 18 }}>
          <DotMatrix size={84} />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T size={20} weight="bold">
              Making the proof
            </T>
            <T size={14} tone="soft">
              On this phone, a few seconds
            </T>
          </View>
        </View>
      </Tray>
    );
  }

  if (step === 'proved') {
    return (
      <Tray title="" stepKey="proved" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, paddingBottom: 6, gap: 14 }}>
          <Seal done size={72} />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T size={20} weight="bold">
              Proof ready
            </T>
            <T size={14} tone="soft" style={{ textAlign: 'center' }}>
              It shows this payment and nothing else.
            </T>
          </View>
        </View>
        <View style={{ marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 16, backgroundColor: p.surface }}>
          <Icon name="link" size={18} color={p.textSoft} />
          <T size={14} tone="soft" numberOfLines={1} style={{ flex: 1 }}>
            {link.replace('https://', '')}
          </T>
        </View>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
          <Button label={copied === 'link' ? 'Copied' : 'Copy'} kind="secondary" icon={copied === 'link' ? 'check' : 'copy'} flex onPress={() => copy('link')} />
          <Button label="Share" icon="share" flex onPress={() => Share.share({ message: link }).catch(() => {})} />
        </View>
      </Tray>
    );
  }

  return (
    <Tray title="Receipt" stepKey="receipt" onClose={onClose} locked={linkBusy}>
      <View style={{ alignItems: 'center', paddingTop: 10 }}>
        {person ? (
          <Avatar name={move.who.slice(1)} size={56} />
        ) : (
          <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={move.who === 'Claim link' ? 'link' : k.icon} size={24} color={p.text} />
          </View>
        )}
        <T size={14} tone="soft" style={{ marginTop: 12 }}>
          {headline(move)}
        </T>
        <View style={{ marginTop: 6 }}>
          <Amount value={move.usd} size={44} sealed={sealed || move.hiddenAmount} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, paddingHorizontal: 12, height: 30, borderRadius: 15, backgroundColor: move.state === 'arriving' ? p.surface : p.sealSoft }}>
          {move.state === 'arriving' ? <Orbit size={16} /> : <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.seal }} />}
          <T size={12} weight="medium" tone={move.state === 'arriving' ? 'soft' : 'seal'}>
            {move.state === 'arriving' ? (move.eta ?? 'On its way') : BADGE[move.kind]}
          </T>
        </View>
      </View>

      <View style={{ marginTop: 18, borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
        <Line label="Date">
          <T size={14}>{fullDate(move.at)}</T>
        </Line>
        <Line label="Coin">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {logo ? <Image source={coinLogo[logo]} style={{ width: 18, height: 18, borderRadius: 9 }} /> : null}
            <T size={14}>{move.symbol ?? move.coin}</T>
            {net ? (
              <>
                <T size={14} tone="faint">
                  on
                </T>
                <Image source={net.logo} style={{ width: 18, height: 18, borderRadius: 5 }} />
                <T size={14}>{net.name}</T>
              </>
            ) : null}
          </View>
        </Line>
        {move.kind === 'swap' && move.gave ? (
          <Line label="Gave">
            <T size={14}>{sealed ? 'Hidden' : `${move.gave.amount} ${move.gave.symbol}`}</T>
          </Line>
        ) : null}
        <Line label="Fee">
          <T size={14}>{move.claimed ? `${CASH_OUT_FEE_PERCENT} vault fee` : move.kind === 'swap' ? `${CASH_OUT_FEE_PERCENT} vault fee, plus the pool's` : move.kind === 'cashout' ? (sealed ? CASH_OUT_FEE_PERCENT : `$${usd(cashOutFee(move.usd)).whole}.${usd(cashOutFee(move.usd)).cents} (${CASH_OUT_FEE_PERCENT})`) : 'Free'}</T>
        </Line>
        {move.kind === 'cashout' && !sealed ? (
          <Line label="They got">
            <T size={14}>${usd(move.usd - cashOutFee(move.usd)).whole}.{usd(move.usd - cashOutFee(move.usd)).cents}</T>
          </Line>
        ) : null}
        {move.note ? (
          <Line label="Note">
            <T size={14}>{move.note}</T>
          </Line>
        ) : null}
        <Line label="Receipt" last>
          <Press haptic="select" onPress={() => copy('ref')} accessibilityLabel={copied === 'ref' ? 'Copied' : ref} accessibilityHint="Copies the receipt number" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <T size={14}>{ref}</T>
            <Icon name={copied === 'ref' ? 'check' : 'copy'} size={15} color={p.textSoft} />
          </Press>
        </Line>
      </View>

      <View style={{ flexDirection: 'row', gap: 8, marginTop: 14, paddingHorizontal: 2 }}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.seal, marginTop: 7 }} />
        <T size={14} tone="seal" style={{ flex: 1 }}>
          {whoSees(move)}
        </T>
      </View>

      {MONEY_LIVE && move.who === 'Claim link' && move.id.startsWith('pay-') ? <SentLinkPanel moveId={move.id} onBusy={setLinkBusy} /> : null}

      {canProve(move) && MONEY_LIVE ? (
        <ProvePanel moveId={move.id} />
      ) : canProve(move) ? (
        <View style={{ marginTop: 16 }}>
          <Button label="Prove this payment" kind="secondary" icon="seal" onPress={() => setStep('prove')} />
        </View>
      ) : null}
    </Tray>
  );
}

function Line({ label, children, last }: { label: string; children: ReactNode; last?: boolean }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 13, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line }}>
      <T size={14} tone="soft">
        {label}
      </T>
      <View style={{ flexShrink: 1, alignItems: 'flex-end' }}>{children}</View>
    </View>
  );
}

function List({ title, icon, items }: { title: string; icon: IconName; items: string[] }) {
  const p = usePalette();
  return (
    <View style={{ flex: 1, padding: 14, borderRadius: 18, backgroundColor: p.surface, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name={icon} size={16} color={p.textSoft} />
        <T size={12} weight="medium" tone="soft">
          {title}
        </T>
      </View>
      {items.map((i) => (
        <T key={i} size={14}>
          {i}
        </T>
      ))}
    </View>
  );
}
