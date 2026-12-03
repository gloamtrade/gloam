import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ScrollView, Share, TextInput, View } from 'react-native';

import { BIO_NAME } from '@/data/platform';
import { Amount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Keypad, nextAmount, TypedAmount } from '@/components/Keypad';
import { Press } from '@/components/Press';
import { CAN_SCAN, ScanView } from '@/components/Scan';
import { DotMatrix } from '@/components/Loaders';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { LiveSendFlow } from '@/flows/LiveSendFlow';
import { avatars } from '@/data/avatars';
import { claimLinkFor, holdings, usd, type Move } from '@/data/mock';
import { MONEY_LIVE } from '@/data/mode';
import { cashOutFee, CASH_OUT_FEE_PERCENT } from '@/data/fees';
import { networkNamed } from '@/data/networks';
import { readScanned } from '@/money/scanned';
import { useActivity } from '@/activity';
import { personLabel, usePeople } from '@/people';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step = 'amount' | 'to' | 'scan' | 'review' | 'sealing' | 'done';
type Mode = 'send' | 'cashout';

const COPY = {
  send: {
    title: 'Send',
    toTitle: 'To',
    placeholder: '@name or address',
    hold: 'Slide to send',
    sealing: 'Sealing your payment',
    sending: 'Sending',
    done: 'Sent',
  },
  cashout: {
    title: 'Cash out',
    toTitle: 'To your wallet',
    placeholder: 'Wallet address',
    hold: 'Slide to cash out',
    sealing: 'Sealing your cash out',
    sending: 'On its way',
    done: 'On its way',
  },
};

type SendProps = {
  mode: Mode;
  onClose: () => void;
  /** Called once, when the payment lands. */
  onDone: (m: Move) => void;
  onReceipt: (m: Move) => void;
  /** A payment request link to pay (real money only). */
  start?: string;
  /** Opens Add money, offered when there is nothing to send yet. */
  onAdd?: () => void;
};

/**
 * With real money on, sending and cashing out run on the real balance
 * (LiveSendFlow: proved on the phone, dry-run against the vault, sent only with
 * MONEY_SEND_LIVE on). The sample flow never runs against a real balance.
 */
export function SendFlow(props: SendProps) {
  if (MONEY_LIVE) return <LiveSendFlow mode={props.mode} onClose={props.onClose} start={props.start} onAdd={props.onAdd} />;
  return <SampleSendFlow {...props} />;
}

function SampleSendFlow({ mode, onClose, onDone, onReceipt, onAdd }: SendProps) {
  const p = usePalette();
  const c = COPY[mode];
  const [step, setStep] = useState<Step>('amount');
  const [typed, setTyped] = useState('0');
  const [shake, setShake] = useState(0);
  const [to, setTo] = useState('');
  const [asLink, setAsLink] = useState(false);
  const [phase, setPhase] = useState<'proof' | 'send'>('proof');
  const { prefs, startNetwork, hidden } = useSession();
  // Starts on the coin that sits on the network Home is on (else your default), when there is one.
  const [coin, setCoin] = useState(() => Math.max(0, holdings.findIndex((h) => h.network === startNetwork)));
  const [made, setMade] = useState<Move | null>(null);
  const { coinBalance, moves, balance: total } = useActivity();
  const people = usePeople();
  const [savedNow, setSavedNow] = useState(false);
  // How many times Face ID said no; the slider resets each time.
  const [denied, setDenied] = useState(0);
  const [copied, setCopied] = useState(false);

  const value = Number(typed) || 0;
  const balance = coinBalance(holdings[coin].symbol);
  const over = value > balance;
  const raw = to.trim();
  const address = /^(0x|gloamr1)/i.test(raw);
  const who = asLink ? 'a claim link' : mode === 'cashout' || address ? short(raw) : raw.startsWith('@') ? raw : `@${raw}`;
  const link = made ? claimLinkFor(made) : '';
  // The last few people you paid, newest first, not counting the ones already saved.
  const recent: string[] = [];
  for (const m of moves) {
    if (recent.length >= 5) break;
    if (m.kind !== 'out' || m.who === 'Claim link') continue;
    const r = m.to ?? (m.who.startsWith('@') ? m.who : null);
    if (r && !people.has(r) && !recent.some((x) => x.toLowerCase() === r.toLowerCase())) recent.push(r);
  }
  const pick = (r: string) => {
    setAsLink(false);
    setTo(r);
  };
  const canSave = mode === 'send' && !asLink && who.startsWith('@') && (savedNow || !people.has(who));

  useEffect(() => {
    if (step !== 'sealing') return;
    const t1 = setTimeout(() => setPhase('send'), 1300);
    // The payment lands once: record it, then the success screen stays until you leave it.
    const t2 = setTimeout(() => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const m: Move = {
        id: String(Date.now()),
        kind: mode === 'cashout' ? 'cashout' : 'out',
        who: asLink ? 'Claim link' : mode === 'cashout' ? `To ${short(raw)}` : who,
        at: Date.now(),
        usd: value,
        coin: holdings[coin].symbol as 'USDC' | 'USDT' | 'USDG',
        to: mode === 'send' && !asLink ? (address ? raw : who) : undefined,
      };
      setMade(m);
      onDone(m);
      setStep('done');
    }, 2300);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  // An empty wallet gets the way to fill it, not a keypad that can't go anywhere.
  if (step === 'amount' && total <= 0) return <NothingToSpend mode={mode} onClose={onClose} onAdd={onAdd} />;

  if (step === 'amount') {
    return (
      <Tray title={c.title} stepKey="amount" onClose={onClose}>
        <View style={{ paddingTop: 18 }}>
          <TypedAmount value={typed} shakeKey={shake} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 6 }}>
            <Press
              haptic="select"
              onPress={() => setCoin((c) => (c + 1) % holdings.length)}
              accessibilityLabel={`Pay in ${holdings[coin].symbol}`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 4, paddingRight: 10, height: 32, borderRadius: 16, backgroundColor: p.surface }}>
              <Image source={holdings[coin].logo} style={{ width: 24, height: 24, borderRadius: 12 }} />
              <T size={14} weight="medium">
                {holdings[coin].symbol}
              </T>
            </Press>
            <T size={14} tone={over ? 'danger' : 'faint'}>
              {over ? 'More than your balance' : hidden ? 'Balance hidden' : `$${usd(balance).whole}.${usd(balance).cents} available`}
            </T>
          </View>
          <Keypad
            onKey={(k) => {
              const n = nextAmount(typed, k);
              if (n === null) {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                setShake((s) => s + 1);
              } else setTyped(n);
            }}
          />
          <View style={{ marginTop: 10 }}>
            <Button
              label="Next"
              kind={value > 0 && !over ? 'primary' : 'secondary'}
              onPress={() => {
                if (value <= 0 || over) {
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                  setShake((s) => s + 1);
                  return;
                }
                setStep('to');
              }}
            />
          </View>
        </View>
      </Tray>
    );
  }

  if (step === 'scan') {
    return (
      <Tray title="Scan a code" stepKey="scan" onClose={onClose} onBack={() => setStep('to')}>
        <ScanView
          hint={mode === 'send' ? 'A Gloam address, an @name or a payment request.' : 'A wallet address.'}
          onCode={(text) => {
            const s = readScanned(text);
            if (s.kind === 'to') setTo(s.text);
            setStep('to');
          }}
        />
      </Tray>
    );
  }

  if (step === 'to') {
    const ready = asLink || to.trim().length > 1;
    return (
      <Tray title={`${c.title} $${usd(value).whole}.${usd(value).cents} to`} stepKey="to" onClose={onClose} onBack={() => setStep('amount')}>
        <View style={{ paddingTop: 16, gap: 18 }}>
          <View
            style={{
              height: 52,
              borderRadius: 18,
              backgroundColor: p.surface,
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: 16,
              gap: 10,
            }}>
            <TextInput
              maxFontSizeMultiplier={1.5}
              value={to}
              onChangeText={(v) => {
                setAsLink(false);
                setTo(v);
              }}
              placeholder={c.placeholder}
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text }}
            />
            {CAN_SCAN ? (
              <Press haptic="select" hitSlop={8} onPress={() => setStep('scan')} accessibilityLabel="Scan a code">
                <Icon name="scan" size={22} color={p.textSoft} />
              </Press>
            ) : null}
          </View>

          {mode === 'send' ? (
            <>
              <People title="Saved" list={people.saved} chosen={raw} onPick={pick} />
              <People title="Recent" list={recent} chosen={raw} onPick={pick} />
              <Press
                haptic="select"
                onPress={() => {
                  setTo('');
                  setAsLink(true);
                }}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 14,
                  padding: 14,
                  borderRadius: 18,
                  borderWidth: 1.5,
                  borderColor: asLink ? p.ink : p.line,
                }}>
                <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="link" size={20} color={p.text} />
                </View>
                <View style={{ flex: 1 }}>
                  <T size={16} weight="medium">
                    Send as a link
                  </T>
                  <T size={14} tone="soft">
                    Anyone can claim it, no app needed
                  </T>
                </View>
              </Press>
            </>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 52, borderRadius: 16, paddingHorizontal: 14, backgroundColor: p.surface }}>
              <Image source={networkNamed(holdings[coin].network).logo} style={{ width: 24, height: 24, borderRadius: 7 }} />
              <T size={14} tone="soft" style={{ flex: 1 }}>
                Lands on {holdings[coin].network} as
              </T>
              <Image source={holdings[coin].logo} style={{ width: 20, height: 20, borderRadius: 10 }} />
              <T size={16} weight="medium">
                {holdings[coin].symbol}
              </T>
            </View>
          )}

          <Button label="Next" kind={ready ? 'primary' : 'secondary'} onPress={() => ready && setStep('review')} />
        </View>
      </Tray>
    );
  }

  if (step === 'review') {
    return (
      <Tray title="Review" stepKey="review" onClose={onClose} onBack={() => setStep('to')}>
        <View style={{ paddingTop: 22, alignItems: 'center' }}>
          <Amount value={value} size={44} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
            <Image source={holdings[coin].logo} style={{ width: 20, height: 20, borderRadius: 10 }} />
            <T size={16} tone="soft">
              {holdings[coin].symbol} to {who}
            </T>
          </View>
        </View>
        <View style={{ marginTop: 22, borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
          <Line label="Fee" value={mode === 'cashout' ? `$${usd(cashOutFee(value)).whole}.${usd(cashOutFee(value)).cents} (${CASH_OUT_FEE_PERCENT})` : 'Free'} />
          {mode === 'cashout' ? <Line label="They get" value={`$${usd(value - cashOutFee(value)).whole}.${usd(value - cashOutFee(value)).cents}`} /> : null}
          <Line label="Arrives" value={mode === 'cashout' ? 'In about a minute' : 'Instantly'} last />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, justifyContent: 'center', marginVertical: 16, paddingHorizontal: 4 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 7, backgroundColor: p.seal }} />
          <T size={14} tone="seal" style={{ flexShrink: 1 }}>
            {mode === 'cashout'
              ? 'The amount and address are public. That it came from you is not.'
              : asLink
                ? 'Only you and whoever opens the link can see it'
                : `Only you and ${who} can see this payment`}
          </T>
        </View>
        {denied > 0 ? (
          <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center', marginBottom: 10 }}>
            {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
          </T>
        ) : null}
        <SlideToConfirm
          key={denied}
          label={c.hold}
          onDone={async () => {
            if (prefs.faceId && !(await confirmWithBiometrics(mode === 'cashout' ? 'Confirm this cash out' : 'Confirm this payment'))) {
              setDenied((d) => d + 1);
              return;
            }
            setStep('sealing');
          }}
        />
      </Tray>
    );
  }

  if (step === 'done') {
    return (
      <Tray bare stepKey="done" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 16 }}>
          <Seal done size={76} />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T size={14} tone="soft">
              {mode === 'cashout' ? 'On its way' : asLink ? 'Link ready' : 'Sent'}
            </T>
            <Amount value={value} size={44} sealed={hidden} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
              <Image source={holdings[coin].logo} style={{ width: 18, height: 18, borderRadius: 9 }} />
              <T size={14} tone="soft">
                {mode === 'cashout' ? (hidden ? `To ${short(raw)}, after the ${CASH_OUT_FEE_PERCENT} fee` : `$${usd(value - cashOutFee(value)).whole}.${usd(value - cashOutFee(value)).cents} to ${short(raw)} after the fee`) : asLink ? 'Anyone with the link can claim it' : `To ${who}, privately`}
              </T>
            </View>
          </View>
        </View>
        {asLink && made ? (
          <View style={{ marginTop: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 16, backgroundColor: p.surface }}>
              <Icon name="link" size={18} color={p.textSoft} />
              <T size={14} tone="soft" numberOfLines={1} style={{ flex: 1 }}>
                {link.replace('https://', '')}
              </T>
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button
                label={copied ? 'Copied' : 'Copy'}
                kind="secondary"
                icon={copied ? 'check' : 'copy'}
                flex
                onPress={async () => {
                  await Clipboard.setStringAsync(link);
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                  setCopied(true);
                }}
              />
              <Button label="Share" icon="share" flex onPress={() => Share.share({ message: link }).catch(() => {})} />
            </View>
          </View>
        ) : null}
        {canSave ? (
          <Press
            haptic="select"
            disabled={savedNow}
            onPress={() => {
              people.add(who);
              setSavedNow(true);
            }}
            accessibilityLabel={savedNow ? `${who} saved` : `Save ${who}`}
            style={{ alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 14, paddingVertical: 8, paddingHorizontal: 12 }}>
            <Icon name={savedNow ? 'check' : 'plus'} size={16} color={p.textSoft} />
            <T size={14} weight="medium" tone="soft">
              {savedNow ? 'Saved' : `Save ${who}`}
            </T>
          </Press>
        ) : null}
        <View style={{ flexDirection: 'row', gap: 10, marginTop: asLink ? 10 : canSave ? 8 : 22 }}>
          <Button label="Receipt" kind="secondary" flex onPress={() => made && onReceipt(made)} />
          <Button label="Done" kind={asLink ? 'secondary' : 'primary'} flex onPress={onClose} />
        </View>
      </Tray>
    );
  }

  return (
    <Tray title={c.title} stepKey={step} onClose={onClose} locked>
      <View style={{ alignItems: 'center', paddingVertical: 26, gap: 18 }}>
        <DotMatrix size={84} />
        <View style={{ alignItems: 'center', gap: 4 }}>
          <T size={20} weight="bold">
            {phase === 'proof' ? c.sealing : c.sending}
          </T>
          <T size={14} tone="soft">
            {phase === 'proof' ? 'On your phone, nowhere else' : 'Almost there'}
          </T>
        </View>
      </View>
    </Tray>
  );
}

/** A row of people to tap: saved ones, or the last few you paid. Hidden when empty. */
function People({ title, list, chosen, onPick }: { title: string; list: string[]; chosen: string; onPick: (to: string) => void }) {
  if (list.length === 0) return null;
  return (
    <View style={{ gap: 10 }}>
      <T size={12} weight="medium" tone="faint">
        {title}
      </T>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 14 }}>
        {list.map((r) => (
          <Press key={r} haptic="select" onPress={() => onPick(r)} accessibilityLabel={`Pay ${personLabel(r)}`} accessibilityState={{ selected: chosen.toLowerCase() === r.toLowerCase() }} style={{ alignItems: 'center', gap: 6, width: 60 }}>
            <Face to={r} selected={chosen.toLowerCase() === r.toLowerCase()} size={48} />
            <T size={12} tone="soft" numberOfLines={1}>
              {personLabel(r)}
            </T>
          </Press>
        ))}
      </ScrollView>
    </View>
  );
}

/** An @name's face, or a wallet mark for a plain address. */
export function Face({ to, selected, size = 48 }: { to: string; selected?: boolean; size?: number }) {
  const p = usePalette();
  if (to.startsWith('@')) return <Avatar name={to.slice(1)} selected={selected} size={size} />;
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: p.surface, borderWidth: selected ? 2 : 0, borderColor: p.ink, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name="wallet" size={size * 0.42} color={p.text} />
    </View>
  );
}

function short(a: string) {
  const v = a.trim();
  return v.length > 14 ? `${v.slice(0, 6)}…${v.slice(-4)}` : v;
}

function Line({ label, value, last }: { label: string; value: string; last?: boolean }) {
  const p = usePalette();
  return (
    <View
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        paddingVertical: 14,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: p.line,
      }}>
      <T size={14} tone="soft">
        {label}
      </T>
      <T size={14}>{value}</T>
    </View>
  );
}

export function Avatar({ name, selected, size = 52, source }: { name: string; selected?: boolean; size?: number; source?: number }) {
  const p = usePalette();
  // The sample faces belong to the sample people only: a real @name never wears one.
  const pic = source ?? (!MONEY_LIVE && Object.hasOwn(avatars, name) ? avatars[name] : undefined);
  if (pic) {
    return (
      <View style={{ width: size, height: size, borderRadius: size / 2, padding: selected ? 2.5 : 0, borderWidth: selected ? 2 : 0, borderColor: p.ink }}>
        <Image source={pic} style={{ flex: 1, borderRadius: size, backgroundColor: p.surface, borderWidth: 1, borderColor: p.line }} accessibilityLabel={`@${name}`} />
      </View>
    );
  }
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: '#2A2C30',
        borderWidth: selected ? 2 : 0,
        borderColor: p.ink,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      <T size={size * 0.4} weight="medium" style={{ color: '#F4F5F6' }}>
        {name.slice(0, 1).toUpperCase()}
      </T>
    </View>
  );
}

/**
 * Nothing in the private balance to send or cash out. Says so and offers Add
 * money (when the caller can open it) instead of an amount that can't go on.
 * When money is already on its way in, it says that instead.
 */
export function NothingToSpend({ mode, onClose, onAdd }: { mode: Mode; onClose: () => void; onAdd?: () => void }) {
  const p = usePalette();
  const { moves } = useActivity();
  const verb = mode === 'send' ? 'send' : 'cash out';
  const coming = moves.some((m) => m.state === 'arriving' && (m.kind === 'add' || m.kind === 'in'));
  return (
    <Tray title={COPY[mode].title} stepKey="empty" onClose={onClose}>
      <View style={{ marginTop: 16, gap: 16 }}>
        <View style={{ padding: 16, borderRadius: 18, backgroundColor: p.surface, gap: 4 }}>
          <T size={16} weight="medium">
            {coming ? 'Your money is on its way' : `Nothing private to ${verb} yet`}
          </T>
          <T size={14} tone="soft">
            {coming ? `You can ${verb} it once it lands.` : onAdd ? `Add money first, then you can ${verb} it.` : 'Add money first, then come back here.'}
          </T>
        </View>
        {onAdd && !coming ? <Button label="Add money" icon="plus" onPress={onAdd} /> : null}
      </View>
    </Tray>
  );
}
