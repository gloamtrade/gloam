import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';

import { Amount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Keypad, nextAmount, TypedAmount } from '@/components/Keypad';
import { Press } from '@/components/Press';
import { DotMatrix } from '@/components/Loaders';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { avatars } from '@/data/avatars';
import { contacts, holdings, usd, type Move } from '@/data/mock';
import { font, usePalette } from '@/theme';

type Step = 'amount' | 'to' | 'review' | 'sealing' | 'done';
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

export function SendFlow({ mode, balance, onClose, onDone }: { mode: Mode; balance: number; onClose: () => void; onDone: (m: Move) => void }) {
  const p = usePalette();
  const c = COPY[mode];
  const [step, setStep] = useState<Step>('amount');
  const [typed, setTyped] = useState('0');
  const [shake, setShake] = useState(0);
  const [to, setTo] = useState('');
  const [asLink, setAsLink] = useState(false);
  const [phase, setPhase] = useState<'proof' | 'send'>('proof');
  const [coin, setCoin] = useState(0);

  const value = Number(typed) || 0;
  const over = value > balance;
  const who = asLink ? 'a claim link' : to.startsWith('@') || mode === 'cashout' ? to : `@${to}`;

  useEffect(() => {
    if (step !== 'sealing') return;
    const t1 = setTimeout(() => setPhase('send'), 1300);
    const t2 = setTimeout(() => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setStep('done');
    }, 2300);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [step]);

  useEffect(() => {
    if (step !== 'done') return;
    const t = setTimeout(() => {
      onDone({
        id: String(Date.now()),
        kind: mode === 'cashout' ? 'cashout' : 'out',
        who: asLink ? 'Claim link' : mode === 'cashout' ? `To ${short(to)}` : who,
        when: 'Now',
        usd: value,
        coin: holdings[coin].symbol as 'USDC' | 'USDT' | 'USDG',
      });
    }, 1500);
    return () => clearTimeout(t);
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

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
            <T size={15} tone={over ? 'danger' : 'faint'}>
              {over ? 'More than your balance' : `$${usd(balance).whole}.${usd(balance).cents} available`}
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

  if (step === 'to') {
    const ready = asLink || to.trim().length > 1;
    return (
      <Tray title={`${c.title} $${usd(value).whole}.${usd(value).cents} to`} stepKey="to" onClose={onClose} onBack={() => setStep('amount')}>
        <View style={{ paddingTop: 16, gap: 18 }}>
          <View
            style={{
              height: 56,
              borderRadius: 18,
              backgroundColor: p.surface,
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: 16,
              gap: 10,
            }}>
            <TextInput
              value={to}
              onChangeText={(v) => {
                setAsLink(false);
                setTo(v);
              }}
              placeholder={c.placeholder}
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              style={{ flex: 1, fontFamily: font.regular, fontSize: 17, color: p.text }}
            />
            <Icon name="scan" size={22} color={p.textSoft} />
          </View>

          {mode === 'send' ? (
            <>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 14 }}>
                {contacts.map((n) => (
                  <Press
                    key={n}
                    haptic="select"
                    onPress={() => {
                      setAsLink(false);
                      setTo(`@${n}`);
                    }}
                    style={{ alignItems: 'center', gap: 6, width: 60 }}>
                    <Avatar name={n} selected={to === `@${n}`} />
                    <T size={13} tone="soft">
                      @{n}
                    </T>
                  </Press>
                ))}
              </ScrollView>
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
              <Image source={require('../../assets/chains/base.png')} style={{ width: 24, height: 24, borderRadius: 7 }} />
              <T size={15} tone="soft" style={{ flex: 1 }}>
                Lands on Base as
              </T>
              <Image source={holdings[coin].logo} style={{ width: 20, height: 20, borderRadius: 10 }} />
              <T size={15} weight="medium">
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
          <Amount value={value} size={56} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
            <Image source={holdings[coin].logo} style={{ width: 20, height: 20, borderRadius: 10 }} />
            <T size={17} tone="soft">
              {holdings[coin].symbol} {mode === 'cashout' ? `to ${short(to)}` : `to ${who}`}
            </T>
          </View>
        </View>
        <View style={{ marginTop: 22, borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
          <Line label="Fee" value="Free" />
          <Line label="Arrives" value={mode === 'cashout' ? 'In about a minute' : 'Instantly'} last />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'center', marginVertical: 16 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.seal }} />
          <T size={14} tone="seal">
            {mode === 'cashout'
              ? 'Nobody can link this to your private balance'
              : asLink
                ? 'Only you and whoever opens the link can see it'
                : `Only you and ${who} can see this payment`}
          </T>
        </View>
        <SlideToConfirm label={c.hold} onDone={() => setStep('sealing')} />
      </Tray>
    );
  }

  return (
    <Tray title={step === 'done' ? '' : c.title} stepKey={step} onClose={onClose}>
      <View style={{ alignItems: 'center', paddingVertical: 26, gap: 18 }}>
        {step === 'done' ? <Seal done /> : <DotMatrix size={84} />}
        <View style={{ alignItems: 'center', gap: 4 }}>
          <T size={22} weight="bold">
            {step === 'done' ? `${c.done} $${usd(value).whole}.${usd(value).cents}` : phase === 'proof' ? c.sealing : c.sending}
          </T>
          <T size={15} tone="soft">
            {step === 'done'
              ? mode === 'cashout'
                ? `To ${short(to)}`
                : asLink
                  ? 'Link copied. Share it with anyone.'
                  : `To ${who}`
              : phase === 'proof'
                ? 'On your phone, nowhere else'
                : 'Almost there'}
          </T>
        </View>
      </View>
    </Tray>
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
      <T size={15} tone="soft">
        {label}
      </T>
      <T size={15}>{value}</T>
    </View>
  );
}

export function Avatar({ name, selected, size = 52, source }: { name: string; selected?: boolean; size?: number; source?: number }) {
  const p = usePalette();
  const pic = source ?? avatars[name];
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
