/**
 * Sending and cashing out with real money on. The phone picks the note, makes
 * the proof and dry-runs the vault call before the review shows anything, so
 * the review says whether it goes through. Sending happens only with
 * MONEY_SEND_LIVE on; otherwise the flow ends saying it checked out and nothing
 * moved.
 *
 * Send: to an @name or a Gloam address, privately, no Gloam fee.
 * Cash out: to a wallet address, with the vault's fee read live. A stablecoin
 * Relay takes from its chain can land on another chain instead (Solana, Base,
 * Ethereum, Arbitrum, BNB Chain), priced by gloam.trade (money/crossChain).
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, Share, View } from 'react-native';
import { formatUnits, isAddress, parseUnits } from 'viem';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Keypad, nextAmount, placesFor, TypedAmount, typedOf } from '@/components/Keypad';
import { FreeInput } from '@/components/FreeInput';
import { PasteButton } from '@/components/PasteButton';
import { CAN_SCAN, ScanView } from '@/components/Scan';
import { DotMatrix, Orbit } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { BIO_NAME } from '@/data/platform';
import { networkNamed } from '@/data/networks';
import { useActivity } from '@/activity';
import { crossChainDestinations, looksSolana, validCrossChainRecipient } from '@/money/crossChain';
import { MONEY_NETWORKS } from '@/money/config';
import { useMoney } from '@/money/MoneyProvider';
import { classifyRecipient, feePercent, type CashOutPlan, type Pot, type SendPlan } from '@/money/spend';
import { readScanned } from '@/money/scanned';
import { tokenLogo } from '@/money/tokenLogo';
import { personLabel, usePeople } from '@/people';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

import { Face, NothingToSpend } from './SendFlow';

type Mode = 'send' | 'cashout';
type Step = 'amount' | 'to' | 'scan' | 'lands' | 'checking' | 'review' | 'sending' | 'checked' | 'done';

const COPY = {
  send: { title: 'Send', placeholder: '@name or address', slide: 'Slide to send', confirm: 'Confirm this payment', sending: 'Sending privately', done: 'Sent' },
  cashout: { title: 'Cash out', placeholder: 'Wallet address', slide: 'Slide to cash out', confirm: 'Confirm this cash out', sending: 'On its way', done: 'On its way' },
};

/** A token amount, two decimals, cut down; dust shows as <0.01. */
function two(v: bigint, decimals: number): string {
  if (v > 0n && v * 100n < 10n ** BigInt(decimals)) return '<0.01';
  const [whole, frac = ''] = formatUnits(v, decimals).split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}


const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

type LiveSendProps = {
  mode: Mode;
  onClose: () => void;
  /** A payment request link to pay: the flow opens on it and reads it once the balance is in. */
  start?: string;
  /** Opens Add money, offered when there is nothing to spend. */
  onAdd?: () => void;
};

export function LiveSendFlow({ mode, onClose, start, onAdd }: LiveSendProps) {
  const p = usePalette();
  const c = COPY[mode];
  const money = useMoney();
  const { prefs, startNetwork, hidden } = useSession();
  const { moves } = useActivity();
  const people = usePeople();
  const [step, setStep] = useState<Step>(start ? 'to' : 'amount');
  const [pots, setPots] = useState<Pot[] | null>(null);
  const [readError, setReadError] = useState(false);
  // Bumped by Try again, so the balance is read once more.
  const [readTry, setReadTry] = useState(0);
  const [at, setAt] = useState(0);
  const [typed, setTyped] = useState('0');
  const [shake, setShake] = useState(0);
  const [to, setTo] = useState(start ?? '');
  // Bumped whenever code (not typing) puts text in the address field, so the field mounts again holding it.
  const [toSet, setToSet] = useState(0);
  const putTo = (v: string) => {
    setTo(v);
    setToSet((n) => n + 1);
  };
  const [problem, setProblem] = useState<string | null>(null);
  const [plan, setPlan] = useState<SendPlan | CashOutPlan | null>(null);
  const [denied, setDenied] = useState(0);
  const [savedNow, setSavedNow] = useState(false);
  const [asLink, setAsLink] = useState(false);
  const [copied, setCopied] = useState(false);
  const [payNote, setPayNote] = useState<string | undefined>(undefined);
  const [readingRequest, setReadingRequest] = useState(false);
  // Cash out only: the destination id when it lands on another chain, null for this chain.
  const [land, setLand] = useState<string | null>(null);
  const { pots: readPots, planSend, planLink, planCashOut, send, cashOut, readRequest } = money;

  // What there is to spend, read once when the flow opens. `pots` is rebuilt on every balance refresh
  // (coming back from another app causes one), so the read follows whether it exists, not which copy:
  // a pick made here stays, and the done screen isn't replaced once the last note is spent.
  const canReadPots = Boolean(readPots);
  useEffect(() => {
    if (!readPots) return;
    let live = true;
    readPots().then(
      (list) => {
        if (!live) return;
        const usable = list.filter((x) => x.largestWei > 0n);
        setPots(usable);
        // Starts on the network Home is on (else your default) when there is money there.
        const i = usable.findIndex((x) => x.net.name === startNetwork);
        setAt(Math.max(0, i));
      },
      () => live && setReadError(true),
    );
    return () => {
      live = false;
    };
  }, [canReadPots, readTry]); // eslint-disable-line react-hooks/exhaustive-deps

  const pot = pots?.[at] ?? null;
  const dests = mode === 'cashout' && pot ? crossChainDestinations(pot.net.chainId, pot.token.address) : [];
  const dest = dests.find((d) => d.id === land) ?? null;
  const amount = (() => {
    if (!pot) return 0n;
    try {
      return parseUnits(typed, pot.token.decimals);
    } catch {
      return 0n;
    }
  })();

  // Proving and the dry run happen once per "Next".
  useEffect(() => {
    if (step !== 'checking' || !pot) return;
    let live = true;
    const q = { chainId: pot.net.chainId, symbol: pot.token.symbol, amountWei: amount, to: to.trim(), ...(payNote ? { payNote } : {}), ...(dest ? { land: dest.id } : {}) };
    const made = mode === 'cashout' ? planCashOut?.(q) : asLink ? planLink?.(q) : planSend?.(q);
    if (!made) return;
    made.then(
      (pl) => {
        if (!live) return;
        setPlan(pl);
        setProblem(pl.dryRun.ok ? null : (pl.dryRun.detail ?? 'The network says this would fail.'));
        setStep('review');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('to');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'sending' || !plan) return;
    let live = true;
    const going = mode === 'send' ? send?.(plan as SendPlan) : cashOut?.(plan as CashOutPlan);
    if (!going) return;
    going.then(
      () => {
        if (!live) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setStep('done');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('review');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  // A payment request link fills in who, the coin, the amount and the note.
  const fillFromRequest = async (link: string) => {
    if (!readRequest || !pots) return;
    setProblem(null);
    setReadingRequest(true);
    try {
      const info = await readRequest(link);
      const i = pots.findIndex((x) => x.net.chainId === info.net.chainId && x.token.address.toLowerCase() === info.token.address.toLowerCase());
      if (i < 0) throw new Error(`This request is for ${info.token.symbol} on ${info.net.name}, and you have no private ${info.token.symbol} there.`);
      if (info.amountWei !== null && info.amountWei > pots[i].largestWei) {
        throw new Error(`This request asks for ${two(info.amountWei, info.token.decimals)} ${info.token.symbol}, more than one send can take from your ${info.net.name} balance.`);
      }
      setAt(i);
      // The exact amount asked for; the screens still show it cut to two decimals.
      if (info.amountWei !== null) setTyped(formatUnits(info.amountWei, info.token.decimals));
      putTo(info.to);
      setPayNote(info.note);
      // A request that names no amount, opened before one was typed, asks for it first.
      setStep(info.amountWei === null && amount === 0n ? 'amount' : 'checking');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setReadingRequest(false);
    }
  };

  // Opened from a request link: read it once, as soon as the balance is in.
  const started = useRef(false);
  useEffect(() => {
    if (!start || started.current || !pots) return;
    started.current = true;
    void fillFromRequest(start);
  }, [pots]); // eslint-disable-line react-hooks/exhaustive-deps

  if (pots && !pot) return <NothingToSpend mode={mode} onClose={onClose} onAdd={onAdd} />;
  if (!pots || !pot) {
    return (
      <Tray title={c.title} stepKey="loading" onClose={onClose}>
        {readError ? (
          <View style={{ marginTop: 16, gap: 16 }}>
            <T size={14} tone="danger" announce>
              {"Couldn't read your balance. Check your connection and try again."}
            </T>
            <Button
              label="Try again"
              kind="secondary"
              onPress={() => {
                setReadError(false);
                setReadTry((n) => n + 1);
              }}
            />
          </View>
        ) : (
          <View style={{ alignItems: 'center', paddingVertical: 32 }}>
            <Orbit size={36} />
          </View>
        )}
      </Tray>
    );
  }

  const sym = pot.token.symbol;
  const logo = tokenLogo(sym);

  if (step === 'amount') {
    const over = amount > pot.largestWei;
    const places = placesFor(pot.token.decimals, pot.stable);
    const most = typedOf(pot.largestWei, pot.token.decimals, places);
    // Max takes the biggest single note; say so when that is less than the balance.
    const atMost = amount > 0n && amount === parseUnits(most, pot.token.decimals) && pot.largestWei < pot.totalWei;
    const overText = amount > pot.totalWei ? 'More than your balance' : `Up to ${two(pot.largestWei, pot.token.decimals)} in one ${mode === 'send' ? 'send' : 'cash out'}`;
    return (
      <Tray title={c.title} stepKey="amount" onClose={onClose}>
        <View style={{ paddingTop: 18 }}>
          <TypedAmount value={typed} shakeKey={shake} prefix={pot.stable ? '$' : ''} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 6 }}>
            <Press
              haptic="select"
              disabled={pots.length < 2}
              onPress={() => setAt((i) => (i + 1) % pots.length)}
              accessibilityLabel={`${sym} on ${pot.net.name}`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 4, paddingRight: 10, height: 32, borderRadius: 16, backgroundColor: p.surface }}>
              <View>
                {logo ? <Image source={logo} style={{ width: 24, height: 24, borderRadius: 12 }} /> : <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: p.line }} />}
                <Image source={networkNamed(pot.net.name).logo} style={{ position: 'absolute', right: -3, bottom: -3, width: 12, height: 12, borderRadius: 4, borderWidth: 1, borderColor: p.surface }} />
              </View>
              <T size={14} weight="medium">
                {sym}
              </T>
            </Press>
            <T size={14} tone={over ? 'danger' : 'faint'}>
              {over ? overText : atMost ? `Most one ${mode === 'send' ? 'send' : 'cash out'} can take` : hidden ? 'Balance hidden' : `${two(pot.totalWei, pot.token.decimals)} on ${pot.net.name}`}
            </T>
            <Press
              haptic="select"
              hitSlop={8}
              accessibilityLabel="Use the most you can"
              onPress={() => setTyped(most)}
              style={{ paddingHorizontal: 12, height: 32, borderRadius: 16, justifyContent: 'center', backgroundColor: p.surface }}>
              <T size={12} weight="medium">
                Max
              </T>
            </Press>
          </View>
          <Keypad
            onKey={(k) => {
              const n = nextAmount(typed, k, places);
              if (n === null) {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                setShake((s) => s + 1);
              } else setTyped(n);
            }}
          />
          <View style={{ marginTop: 10 }}>
            <Button
              label="Next"
              kind={amount > 0n && !over ? 'primary' : 'secondary'}
              onPress={() => {
                if (amount <= 0n || over) {
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                  setShake((s) => s + 1);
                  return;
                }
                setProblem(null);
                setStep('to');
              }}
            />
          </View>
        </View>
      </Tray>
    );
  }

  const shown = `${pot.stable ? '$' : ''}${two(amount, pot.token.decimals)}${pot.stable ? '' : ` ${sym}`}`;
  const raw = to.trim();

  if (step === 'lands') {
    // This chain first, then every chain Relay can take it to.
    const options = [
      { id: null, chain: pot.net.name, logo: networkNamed(pot.net.name).logo, symbol: sym },
      ...dests.map((d) => ({ id: d.id, chain: d.chain, logo: d.logo, symbol: d.token.symbol })),
    ];
    return (
      <Tray title="Lands on" stepKey="lands" onClose={onClose} onBack={() => setStep('to')}>
        <ScrollView style={{ maxHeight: 440, marginTop: 8 }} showsVerticalScrollIndicator={false}>
          {options.map((o, i) => {
            const picked = o.id === (dest?.id ?? null);
            return (
              <Press
                key={o.id ?? 'here'}
                haptic="select"
                accessibilityLabel={`${o.chain}, ${o.symbol}`}
                accessibilityState={{ selected: picked }}
                onPress={() => {
                  // A Solana address can't stay when the money goes to a 0x chain, and the reverse.
                  const next = dests.find((d) => d.id === o.id) ?? null;
                  if ((next?.kind === 'svm') !== (dest?.kind === 'svm')) putTo('');
                  setLand(o.id);
                  setProblem(null);
                  setStep('to');
                }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: p.line }}>
                <Image source={o.logo} style={{ width: 34, height: 34, borderRadius: 10 }} />
                <View style={{ flex: 1 }}>
                  <T size={16}>{o.chain}</T>
                  <T size={14} tone="soft">
                    {o.symbol}
                  </T>
                </View>
                {picked ? <Icon name="check" size={20} color={p.text} /> : null}
              </Press>
            );
          })}
        </ScrollView>
      </Tray>
    );
  }

  if (step === 'scan') {
    // A code read by the camera fills the field the way Paste does; the field's own checks still apply.
    const took = (text: string) => {
      const s = readScanned(text);
      setAsLink(false);
      setPayNote(undefined);
      setProblem(null);
      if (s.kind === 'claim') setProblem("That's a claim link. Open it from Receive, under Claim a link.");
      else if (s.kind === 'request' && mode !== 'send') setProblem("That's a payment request. Pay it from Send.");
      else if (s.kind === 'unknown') setProblem("That code isn't an address or a Gloam link.");
      else if (s.kind === 'to' && s.chainId && mode === 'cashout' && pot && s.chainId !== (dest?.chainId ?? pot.net.chainId)) {
        // An exchange's code can name its network. Paying that address on another one can lose the money, so it isn't filled in.
        const named = dests.find((d) => d.chainId === s.chainId)?.chain ?? MONEY_NETWORKS.find((n) => n.chainId === s.chainId)?.name;
        const here = dest?.chain ?? pot.net.name;
        setProblem(
          named
            ? `That code is for ${named}, and this cash out lands on ${here}.${dests.some((d) => d.chainId === s.chainId) ? ` Pick ${named} under Lands on, then scan again.` : ''}`
            : `That code is for another network, and this cash out lands on ${here}.`,
        );
      } else putTo(s.text);
      setStep('to');
    };
    return (
      <Tray title="Scan a code" stepKey="scan" onClose={onClose} onBack={() => setStep('to')}>
        <ScanView
          hint={mode === 'send' ? 'A Gloam address, an @name or a payment request.' : dest?.kind === 'svm' ? 'A Solana address.' : 'A wallet address.'}
          onCode={took}
        />
      </Tray>
    );
  }

  if (step === 'to' || step === 'checking') {
    // What the field holds, checked as you type: a wallet address belongs in Cash out, and the reverse.
    const r = mode === 'send' ? classifyRecipient(raw) : null;
    const hint =
      mode === 'send'
        ? r?.kind === 'address'
          ? 'That is a wallet address. Sending there is a cash out, which is public.'
          : r?.kind === 'bad' && raw.length > 3
            ? r.why
            : null
        : raw.startsWith('gloamr1') || raw.startsWith('@')
          ? 'That is a Gloam address. Use Send to pay it privately.'
          : dest?.kind === 'svm'
            ? raw.startsWith('0x') && raw.length >= 42
              ? 'That is a 0x address. Paste the Solana address that gets the USDC.'
              : raw.length >= 32 && !validCrossChainRecipient(dest, raw)
                ? "That isn't a Solana address. Check it and paste it again."
                : null
            : looksSolana(raw) && !raw.startsWith('0x')
              ? dests.some((d) => d.kind === 'svm')
                ? 'That is a Solana address. Pick Solana under Lands on.'
                : `That is a Solana address. A cash out on ${pot.net.name} needs a 0x address.`
              : raw && !isAddress(raw) && raw.length >= 42
                ? "That address doesn't check out. Copy it again."
                : null;
    // A payment request link (gloam.trade/r#...) pasted here fills in who, the coin and the amount.
    const isRequest = mode === 'send' && /\/r(#|%23)[0-9A-Za-z]{8,}/.test(raw);
    const ready = mode === 'send' ? asLink || isRequest || r?.kind === 'gloam' || r?.kind === 'name' : dest ? validCrossChainRecipient(dest, raw) : isAddress(raw);
    const recent: string[] = [];
    for (const m of moves) {
      if (recent.length >= 5) break;
      if (m.kind !== 'out' || !m.to?.startsWith('@')) continue;
      if (!people.has(m.to) && !recent.some((x) => x.toLowerCase() === m.to!.toLowerCase())) recent.push(m.to);
    }
    const checking = step === 'checking';
    const next = () => {
      if (!ready || checking || readingRequest) return;
      if (isRequest) {
        void fillFromRequest(raw);
        return;
      }
      setProblem(null);
      setStep('checking');
    };
    return (
      <Tray title={isRequest && amount === 0n ? 'Pay a request' : `${c.title} ${shown} to`} stepKey="to" onClose={onClose} onBack={checking ? undefined : () => setStep('amount')} locked={checking}>
        <View style={{ paddingTop: 16, gap: 18 }}>
          <View style={{ height: 52, borderRadius: 18, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 }}>
            <FreeInput
              key={toSet}
              text={to}
              editable={!checking}
              onChangeText={(v) => {
                setTo(v);
                setAsLink(false);
                setPayNote(undefined);
                setProblem(null);
              }}
              placeholder={dest?.kind === 'svm' ? 'Solana address' : dest ? `Wallet address on ${dest.chain}` : c.placeholder}
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              returnKeyType="next"
              onSubmitEditing={next}
              style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text }}
            />
            {!raw && !checking ? (
              <PasteButton
                onText={(got) => {
                  putTo(got);
                  setAsLink(false);
                  setPayNote(undefined);
                  setProblem(null);
                }}
              />
            ) : null}
            {!raw && !checking && CAN_SCAN ? (
              <Press haptic="select" hitSlop={8} onPress={() => setStep('scan')} accessibilityLabel="Scan a code" style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="scan" size={18} color={p.text} />
              </Press>
            ) : null}
            {raw && !checking ? (
              <Press
                haptic="select"
                hitSlop={8}
                onPress={() => {
                  putTo('');
                  setPayNote(undefined);
                  setProblem(null);
                }}
                accessibilityLabel="Clear the address"
                style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="close" size={14} color={p.textSoft} />
              </Press>
            ) : null}
          </View>
          {problem || (hint && !asLink) ? (
            <T size={14} tone="danger" announce>
              {problem ?? hint}
            </T>
          ) : null}
          {mode === 'send' && !checking ? (
            <>
              <People title="Saved" list={people.saved} chosen={raw} onPick={(r) => { setAsLink(false); putTo(r); }} />
              <People title="Recent" list={recent} chosen={raw} onPick={(r) => { setAsLink(false); putTo(r); }} />
              <Press
                haptic="select"
                onPress={() => {
                  putTo('');
                  setProblem(null);
                  setAsLink(true);
                }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, borderRadius: 18, borderWidth: 1.5, borderColor: asLink ? p.ink : p.line }}>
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
          ) : mode === 'cashout' ? (
            <Press
              haptic="select"
              disabled={dests.length === 0 || checking}
              onPress={() => setStep('lands')}
              accessibilityLabel={`Lands on ${dest?.chain ?? pot.net.name} as ${dest?.token.symbol ?? sym}${dests.length ? '. Change where it lands' : ''}`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: p.surface }}>
              <Image source={dest?.logo ?? networkNamed(pot.net.name).logo} style={{ width: 28, height: 28, borderRadius: 8 }} />
              <View style={{ flex: 1 }}>
                <T size={12} tone="faint">
                  Lands on
                </T>
                <T size={16} weight="medium" numberOfLines={1}>
                  {dest?.chain ?? pot.net.name}
                </T>
              </View>
              {(dest ? tokenLogo(dest.token.symbol) : logo) ? <Image source={dest ? tokenLogo(dest.token.symbol) : logo} style={{ width: 20, height: 20, borderRadius: 10 }} /> : null}
              <T size={14} tone="soft">
                {dest?.token.symbol ?? sym}
              </T>
              {dests.length ? <Icon name="chevron" size={14} color={p.textFaint} /> : null}
            </Press>
          ) : null}
          {isRequest && !problem && !checking ? (
            <T size={14} tone="soft">
              A payment request. Next fills in who, the coin and the amount.
            </T>
          ) : null}
          {checking || readingRequest ? (
            <View style={{ alignItems: 'center', gap: 8, paddingVertical: 6 }}>
              <DotMatrix size={40} />
              <T size={14} tone="soft">
                {readingRequest ? 'Reading the request' : 'Sealing it on your phone'}
              </T>
            </View>
          ) : (
            <Button label="Next" kind={ready ? 'primary' : 'secondary'} onPress={next} />
          )}
        </View>
      </Tray>
    );
  }

  if (!plan) return null;
  const order = 'fee' in plan ? (plan.crossChain ?? null) : null;
  const who = 'payee' in plan ? (plan.link ? 'a claim link' : plan.payee.label) : short(order?.recipient ?? plan.to);

  if (step === 'review' || step === 'sending') {
    const cash = 'fee' in plan ? plan : null;
    return (
      <Tray title="Review" stepKey="review" onClose={onClose} onBack={step === 'sending' ? undefined : () => setStep('to')} locked={step === 'sending'}>
        <View style={{ paddingTop: 22, alignItems: 'center' }}>
          <T size={44} weight="light">
            {shown}
          </T>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
            {logo ? <Image source={logo} style={{ width: 20, height: 20, borderRadius: 10 }} /> : null}
            <T size={16} tone="soft">
              {sym} {'link' in plan && plan.link ? 'as' : 'to'} {who}
              {order ? ` on ${order.destination.chain}` : ''}
            </T>
          </View>
        </View>
        <View style={{ marginTop: 22, borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
          {payNote ? <Line label="For" value={payNote} /> : null}
          <Line label="Fee" value={cash ?`${two(cash.fee.fee, pot.token.decimals)} ${sym} (${feePercent(cash.fee.bps)})` : 'Free'} />
          {order ? <Line label="Network fee" value={`About $${order.feeUsd.toFixed(2)}`} /> : null}
          {order ? (
            <Line label="They get" value={`About ${two(BigInt(order.receive.amountRaw), order.destination.decimals)} ${order.destination.symbol}`} />
          ) : cash ? (
            <Line label="They get" value={`${two(cash.fee.receives, pot.token.decimals)} ${sym}`} />
          ) : null}
          <Line label="Checked" value={plan.dryRun.ok ? `Goes through on ${pot.net.name}` : 'Would fail'} last />
        </View>
        {order ? (
          <T size={12} tone="faint" style={{ marginTop: 10, paddingHorizontal: 4 }}>
            {`At least ${two(BigInt(order.receive.minimumRaw), order.destination.decimals)} ${order.destination.symbol} arrives. If it can't land, the ${sym} comes back to your wallet, publicly.`}
          </T>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, justifyContent: 'center', marginVertical: 16, paddingHorizontal: 4 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 7, backgroundColor: p.seal }} />
          <T size={14} tone="seal" style={{ flexShrink: 1 }}>
            {cash
              ? 'The amount and address are public. That it came from you is not.'
              : 'link' in plan && plan.link
                ? 'Only you and whoever opens the link can see it'
                : `Only you and ${who} can see this payment`}
          </T>
        </View>
        {problem ? (
          <T size={14} tone="danger" announce style={{ textAlign: 'center', marginBottom: 10 }}>
            {problem}
          </T>
        ) : denied > 0 ? (
          <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center', marginBottom: 10 }}>
            {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
          </T>
        ) : null}
        {step === 'sending' ? (
          <View style={{ alignItems: 'center', gap: 8, paddingVertical: 8 }}>
            <DotMatrix size={40} />
            <T size={14} tone="soft">
              {c.sending}
            </T>
          </View>
        ) : plan.dryRun.ok ? (
          <SlideToConfirm
            key={denied}
            label={c.slide}
            onDone={async () => {
              if (prefs.faceId && !(await confirmWithBiometrics(c.confirm))) {
                setDenied((d) => d + 1);
                return;
              }
              setProblem(null);
              setStep(MONEY_SEND_LIVE ? 'sending' : 'checked');
            }}
          />
        ) : (
          <Button label="Back" kind="secondary" onPress={() => setStep('to')} />
        )}
      </Tray>
    );
  }

  if (step === 'checked') {
    return (
      <Tray bare stepKey="checked" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
          <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="check" size={28} color={p.text} />
          </View>
          <T size={20} weight="bold">
            Checked, not sent
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            {order
              ? `The proof was made on this phone, the move to ${order.destination.chain} was priced, and ${pot.net.name} accepted it in a dry run. Sending is off in this build, so nothing moved.`
              : `The proof was made on this phone and ${pot.net.name} accepted it in a dry run. Sending is off in this build, so nothing moved.`}
          </T>
        </View>
        <View style={{ marginTop: 18 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  const canSave = mode === 'send' && who.startsWith('@') && (savedNow || !people.has(who));
  return (
    <Tray bare stepKey="done" onClose={onClose}>
      <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
        <Seal done size={76} />
        <T size={14} tone="soft">
          {c.done}
        </T>
        <T size={44} weight="light">
          {hidden ? '••••' : shown}
        </T>
        <T size={14} tone="soft">
          {order ? `To ${who} on ${order.destination.chain}, after the fees` : 'fee' in plan ? `To ${who}, after the fee` : 'link' in plan && plan.link ? 'Anyone with the link can claim it' : `To ${who}, privately`}
        </T>
      </View>
      {'link' in plan && plan.link ? (
        <View style={{ marginTop: 18, gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 16, backgroundColor: p.surface }}>
            <Icon name="link" size={18} color={p.textSoft} />
            <T size={14} tone="soft" numberOfLines={1} style={{ flex: 1 }}>
              {plan.link.url.replace(/^https:\/\//, '')}
            </T>
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button
              label={copied ? 'Copied' : 'Copy'}
              kind="secondary"
              icon={copied ? 'check' : 'copy'}
              flex
              onPress={async () => {
                await Clipboard.setStringAsync(plan.link!.url);
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                setCopied(true);
              }}
            />
            <Button label="Share" icon="share" flex onPress={() => Share.share({ message: plan.link!.url }).catch(() => {})} />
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
          style={{ alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 14, paddingVertical: 8, paddingHorizontal: 12 }}>
          <Icon name={savedNow ? 'check' : 'plus'} size={16} color={p.textSoft} />
          <T size={14} weight="medium" tone="soft">
            {savedNow ? 'Saved' : `Save ${who}`}
          </T>
        </Press>
      ) : null}
      <View style={{ marginTop: canSave ? 8 : 22 }}>
        <Button label="Done" onPress={onClose} />
      </View>
    </Tray>
  );
}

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

function Line({ label, value, last }: { label: string; value: string; last?: boolean }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 14, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line }}>
      <T size={14} tone="soft">
        {label}
      </T>
      <T size={14} style={{ flexShrink: 1, textAlign: 'right' }}>
        {value}
      </T>
    </View>
  );
}
