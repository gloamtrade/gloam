/**
 * Bringing money over from another chain, with real money on (money/bridgeIn):
 * an amount, where it lands, a refund address when the chain isn't EVM, then a
 * one-time deposit address. The phone follows the order until it is in the
 * Gloam wallet, then hands over to adding it privately (OwnWalletAdd). The
 * order is kept on the phone, so closing the app never loses track of it.
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { Icon } from '@/components/Icon';
import { Keypad, nextAmount, placesFor, TypedAmount } from '@/components/Keypad';
import { Elapsed, Orbit } from '@/components/Loaders';
import { PasteButton } from '@/components/PasteButton';
import { Press } from '@/components/Press';
import { QR } from '@/components/QR';
import { Seal } from '@/components/Sealing';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { networkNamed } from '@/data/networks';
import { endArriving, startArriving, updateArriving } from '@/live/arriving';
import {
  ADDRESS_NAME,
  amountProblem,
  arrivesIn,
  BRIDGE_LANDS,
  bridgeSource,
  bridgeStatus,
  landFor,
  OPEN_BRIDGE_KEY,
  requestBridgeQuote,
  validSourceAddress,
  type BridgeLand,
  type BridgeQuote,
  type BridgeSource,
  type BridgeStage,
  type OpenBridge,
} from '@/money/bridgeIn';
import { useMoney } from '@/money/MoneyProvider';
import { tokenLogo } from '@/money/tokenLogo';
import { useSession } from '@/session';
import { save } from '@/storage';
import { font, usePalette } from '@/theme';

type Step = 'amount' | 'details' | 'lands' | 'address' | 'tracking';

const ETHEREUM = require('../../assets/chains/ethereum.png');

/** A coin's mark: its own logo, else Ether's for ETH, else the chain it is native to. */
const coinMark = (symbol: string, from: BridgeSource) => tokenLogo(symbol) ?? (symbol === 'ETH' ? ETHEREUM : from.logo);

/** "About" figures from the bridge, two places, cut down so nothing reads higher than it is. */
function two(v: string): string {
  const [whole, frac = ''] = v.split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}

/** Where orders are made and followed: gloam.trade, or a stand-in on the dev flow screen. */
export type BridgeApi = { quote: typeof requestBridgeQuote; status: typeof bridgeStatus };
const REAL: BridgeApi = { quote: requestBridgeQuote, status: bridgeStatus };

export function BridgeInFlow({
  from,
  resume,
  onClose,
  onBack,
  onAddPrivately,
  api = REAL,
}: {
  api?: BridgeApi;
  from: BridgeSource;
  /** An order already on its way, picked up where it was left. */
  resume?: OpenBridge;
  onClose: () => void;
  onBack: () => void;
  onAddPrivately: (start: { chainId: number; token: string }) => void;
}) {
  const p = usePalette();
  const money = useMoney();
  const { startNetwork } = useSession();
  const [step, setStep] = useState<Step>(resume ? 'tracking' : 'amount');
  const [coinAt, setCoinAt] = useState(0);
  const [typed, setTyped] = useState('0');
  const [shake, setShake] = useState(0);
  const [land, setLand] = useState<BridgeLand>(() => landFor(startNetwork));
  const [refund, setRefund] = useState('');
  const [refundSet, setRefundSet] = useState(0);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [quote, setQuote] = useState<BridgeQuote | null>(null);
  const [order, setOrder] = useState<OpenBridge | null>(resume ?? null);
  const [copied, setCopied] = useState(false);

  const c = from.coins[coinAt];
  const wallet = money.depositAddress;
  const needsRefund = from.kind !== 'evm';
  const refundName = from.kind === 'evm' ? '' : ADDRESS_NAME[from.kind];

  const ask = async () => {
    if (asking) return;
    if (!wallet) {
      setProblem("Your Gloam wallet isn't open on this phone yet. Try again in a moment.");
      return;
    }
    if (needsRefund && !validSourceAddress(from.kind, refund.trim())) {
      setProblem(`That isn't a ${refundName} address. Check it and paste it again.`);
      return;
    }
    setProblem(null);
    setAsking(true);
    try {
      const q = await api.quote({ from, coin: c, amount: typed, land, wallet, refundTo: refund });
      const open: OpenBridge = {
        requestId: q.requestId,
        depositAddress: q.depositAddress,
        from: from.name,
        symbol: c.symbol,
        amount: q.send.amount,
        land: land.name,
        landChainId: land.chainId,
        landToken: land.token,
        receiveSymbol: q.receive.symbol,
        at: Date.now(),
        wallet,
      };
      // Kept before it shows: once the address is on screen, money can be on its way to it.
      // A stand-in (the flow check) keeps nothing, so it can't touch a real order's place.
      if (api === REAL) save(OPEN_BRIDGE_KEY, open);
      setQuote(q);
      setOrder(open);
      setStep('address');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setAsking(false);
    }
  };

  if (step === 'amount') {
    const shown = c.stable ? 'Dollars' : c.symbol;
    return (
      <Tray title={`From ${from.name}`} stepKey="bridge-amount" onClose={onClose} onBack={onBack}>
        <View style={{ paddingTop: 18 }}>
          <TypedAmount value={typed} shakeKey={shake} prefix={c.stable ? '$' : ''} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 6 }}>
            <Press
              haptic="select"
              disabled={from.coins.length < 2}
              onPress={() => {
                setCoinAt((i) => (i + 1) % from.coins.length);
                setTyped('0');
                setProblem(null);
              }}
              accessibilityLabel={`${c.symbol} on ${from.name}${from.coins.length > 1 ? '. Change the coin' : ''}`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 4, paddingRight: 10, height: 32, borderRadius: 16, backgroundColor: p.surface }}>
              <View>
                <Image source={coinMark(c.symbol, from)} style={{ width: 24, height: 24, borderRadius: 12 }} />
                <Image source={from.logo} style={{ position: 'absolute', right: -3, bottom: -3, width: 12, height: 12, borderRadius: 4, borderWidth: 1, borderColor: p.surface }} />
              </View>
              <T size={14} weight="medium">
                {c.symbol}
              </T>
              {from.coins.length > 1 ? <Icon name="chevron" size={12} color={p.textFaint} /> : null}
            </Press>
            <T size={14} tone={problem ? 'danger' : 'faint'}>
              {problem ?? (c.stable ? `${shown}, $1 to $25,000` : `In ${shown}`)}
            </T>
          </View>
          <Keypad
            onKey={(k) => {
              const n = nextAmount(typed, k, placesFor(c.decimals, c.stable));
              if (n === null) {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                setShake((s) => s + 1);
              } else {
                setTyped(n);
                setProblem(null);
              }
            }}
          />
          <View style={{ marginTop: 10 }}>
            <Button
              label="Next"
              kind={amountProblem(c, typed) ? 'secondary' : 'primary'}
              onPress={() => {
                const why = amountProblem(c, typed);
                if (why) {
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                  setShake((s) => s + 1);
                  setProblem(why === 'Enter an amount.' ? null : why);
                  return;
                }
                setProblem(null);
                setStep('details');
              }}
            />
          </View>
        </View>
      </Tray>
    );
  }

  if (step === 'lands') {
    return (
      <Tray title="Lands on" stepKey="bridge-lands" onClose={onClose} onBack={() => setStep('details')}>
        <ScrollView style={{ marginTop: 6 }} showsVerticalScrollIndicator={false}>
          {BRIDGE_LANDS.map((l, i) => (
            <Press
              key={l.chainId}
              haptic="select"
              accessibilityLabel={`${l.name}, ${l.symbol}`}
              accessibilityState={{ selected: l.chainId === land.chainId }}
              onPress={() => {
                setLand(l);
                setProblem(null);
                setStep('details');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: p.line }}>
              <Image source={networkNamed(l.name).logo} style={{ width: 34, height: 34, borderRadius: 10 }} />
              <View style={{ flex: 1 }}>
                <T size={16}>{l.name}</T>
                <T size={14} tone="soft">
                  {l.symbol}
                </T>
              </View>
              {l.chainId === land.chainId ? <Icon name="check" size={20} color={p.text} /> : null}
            </Press>
          ))}
        </ScrollView>
      </Tray>
    );
  }

  if (step === 'details') {
    const amountShown = c.stable ? `$${typed}` : `${typed} ${c.symbol}`;
    return (
      <Tray title={`Bring over ${amountShown}`} stepKey="bridge-details" onClose={onClose} onBack={asking ? undefined : () => setStep('amount')} locked={asking}>
        <View style={{ paddingTop: 16, gap: 14 }}>
          <Press
            haptic="select"
            disabled={asking}
            onPress={() => setStep('lands')}
            accessibilityLabel={`Lands on ${land.name} as ${land.symbol}. Change where it lands`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: p.surface }}>
            <Image source={networkNamed(land.name).logo} style={{ width: 28, height: 28, borderRadius: 8 }} />
            <View style={{ flex: 1 }}>
              <T size={12} tone="faint">
                Lands on
              </T>
              <T size={16} weight="medium">
                {land.name}
              </T>
            </View>
            {tokenLogo(land.symbol) ? <Image source={tokenLogo(land.symbol)} style={{ width: 20, height: 20, borderRadius: 10 }} /> : null}
            <T size={14} tone="soft">
              {land.symbol}
            </T>
            <Icon name="chevron" size={16} color={p.textFaint} />
          </Press>
          {needsRefund ? (
            <View style={{ gap: 8 }}>
              <View style={{ height: 52, borderRadius: 18, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 }}>
                <FreeInput
                  key={refundSet}
                  text={refund}
                  editable={!asking}
                  onChangeText={(v) => {
                    setRefund(v);
                    setProblem(null);
                  }}
                  placeholder={`Your ${refundName} address`}
                  placeholderTextColor={p.textFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  autoComplete="off"
                  returnKeyType="done"
                  onSubmitEditing={() => void ask()}
                  style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text }}
                />
                {!refund && !asking ? (
                  <PasteButton
                    onText={(got) => {
                      setRefund(got.trim());
                      setRefundSet((n) => n + 1);
                      setProblem(null);
                    }}
                  />
                ) : null}
                {refund && !asking ? (
                  <Press
                    haptic="select"
                    hitSlop={8}
                    onPress={() => {
                      setRefund('');
                      setRefundSet((n) => n + 1);
                      setProblem(null);
                    }}
                    accessibilityLabel={`Clear the ${refundName} address`}
                    style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="close" size={14} color={p.textSoft} />
                  </Press>
                ) : null}
              </View>
              <T size={12} tone="faint" style={{ paddingHorizontal: 4 }}>
                {"If it can't come over, it goes back to this address."}
              </T>
            </View>
          ) : null}
          <T size={14} tone="soft" style={{ paddingHorizontal: 4 }}>
            {`It lands in your Gloam wallet on ${land.name} as ${land.symbol}. Then you add it privately.`}
          </T>
          {problem ? (
            <T size={14} tone="danger" announce style={{ paddingHorizontal: 4 }}>
              {problem}
            </T>
          ) : null}
          <Button label="Get the address" busy={asking} onPress={() => void ask()} />
        </View>
      </Tray>
    );
  }

  if (step === 'address' && quote) {
    const sendShown = `${quote.send.amount} ${quote.send.symbol}`;
    const fee = quote.feeUsd + (quote.appFee?.usd ?? 0);
    return (
      <Tray title="Send it here" stepKey="bridge-address" onClose={onClose}>
        <View style={{ paddingTop: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
            <T size={16} tone="soft">
              Send exactly
            </T>
            <Image source={coinMark(quote.send.symbol, from)} style={{ width: 20, height: 20, borderRadius: 10 }} />
            <T size={16} weight="medium">
              {sendShown}
            </T>
            <T size={16} tone="soft">
              on {from.name}
            </T>
          </View>
          <View style={{ alignItems: 'center', marginTop: 16 }}>
            <View style={{ padding: 14, borderRadius: 24, borderWidth: 1, borderColor: p.line, backgroundColor: '#FFFFFF' }}>
              <QR value={quote.depositAddress} size={156} ink="#0B0C0E" paper="#FFFFFF" />
            </View>
          </View>
          <Press
            haptic="select"
            onPress={async () => {
              await Clipboard.setStringAsync(quote.depositAddress);
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
            accessibilityLabel="Copy the deposit address"
            style={{ marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 16, borderWidth: 1, borderColor: p.line }}>
            <T size={14} style={{ flex: 1 }}>
              {quote.depositAddress}
            </T>
            <T size={14} weight="medium">
              {copied ? 'Copied' : 'Copy'}
            </T>
          </Press>
          <View style={{ marginTop: 12, borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
            <Line label="You get about" value={`${two(quote.receive.amount)} ${quote.receive.symbol}`} />
            <Line label="At least" value={`${two(quote.receive.minimum)} ${quote.receive.symbol}`} />
            <Line label="Bridge fee" value={fee > 0 && fee < 0.01 ? 'Under $0.01' : `About $${fee.toFixed(2)}`} />
            <Line label="Arrives" value={arrivesIn(quote)} last />
          </View>
          <T size={12} tone="faint" style={{ marginTop: 10, paddingHorizontal: 4 }}>
            {`Send only ${quote.send.symbol} on ${from.name}, and use this address for this transfer only. Sending from an exchange works too.`}
          </T>
          <View style={{ marginTop: 14 }}>
            <Button label="I've sent it" onPress={() => setStep('tracking')} />
          </View>
        </View>
      </Tray>
    );
  }

  if (!order) return null;
  return <Tracking order={order} logo={from.logo} status={api.status} keep={api === REAL} onClose={onClose} onAddPrivately={onAddPrivately} />;
}

const STAGES = (o: OpenBridge) => [`Waiting for it on ${o.from}`, `Bringing it to ${o.land}`, 'In your Gloam wallet'];

/** Follows the order with gloam.trade every 5 seconds, until it lands or comes back. */
function Tracking({
  order,
  logo,
  status,
  keep,
  onClose,
  onAddPrivately,
}: {
  order: OpenBridge;
  logo: number;
  status: BridgeApi['status'];
  keep: boolean;
  onClose: () => void;
  onAddPrivately: (start: { chainId: number; token: string }) => void;
}) {
  const p = usePalette();
  const [stage, setStage] = useState<BridgeStage>('waiting');
  const stages = STAGES(order);
  const at = stage === 'waiting' ? 0 : stage === 'moving' ? 1 : 3;
  const ended = stage === 'done';
  const last = useRef<BridgeStage>('waiting');

  useEffect(() => {
    startArriving({ title: `Coming from ${order.from}`, detail: stages[0], progress: 0.15, eta: order.from === 'Bitcoin' ? 'About 20 min' : 'A few minutes' });
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      const s = await status(order.requestId, order.depositAddress);
      if (!live) return;
      if (s && s.stage !== last.current) {
        last.current = s.stage;
        setStage(s.stage);
        if (s.stage === 'moving') updateArriving({ title: `Coming from ${order.from}`, detail: stages[1], progress: 0.55, eta: 'About a minute' });
        if (s.stage === 'done') {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          endArriving({ title: `Arrived from ${order.from}`, detail: 'In your Gloam wallet', progress: 1, eta: 'Done' });
        }
        if (s.stage === 'failed' || s.stage === 'refunded') endArriving({ title: `Back on ${order.from}`, detail: "It didn't come over", progress: 1, eta: 'Done' });
      }
      if (s?.stage === 'done' || s?.stage === 'failed' || s?.stage === 'refunded') {
        // Finished either way: nothing left to follow.
        if (keep) save(OPEN_BRIDGE_KEY, null);
        return;
      }
      timer = setTimeout(tick, 5000);
    };
    void tick();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [order.requestId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (stage === 'failed' || stage === 'refunded') {
    return (
      <Tray bare stepKey="bridge-back" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
          <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="close" size={26} color={p.text} />
          </View>
          <T size={20} weight="bold">
            {stage === 'refunded' ? 'Sent back' : "It didn't come over"}
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            {stage === 'refunded'
              ? `The bridge couldn't bring it over, so it went back on ${order.from}.`
              : `The bridge couldn't bring it over. If ${order.from} took the money, it goes back to where it came from.`}
          </T>
        </View>
        <View style={{ marginTop: 18 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  return (
    <Tray title={ended ? '' : 'On its way'} stepKey={ended ? 'bridge-arrived' : 'bridge-tracking'} onClose={onClose}>
      <View style={{ paddingTop: ended ? 4 : 16 }}>
        {ended ? (
          <View style={{ alignItems: 'center', gap: 14, paddingBottom: 18 }}>
            <Seal done size={72} />
            <View style={{ alignItems: 'center', gap: 4 }}>
              <T size={20} weight="bold">
                {"It's in your Gloam wallet"}
              </T>
              <T size={14} tone="soft" style={{ textAlign: 'center' }}>
                {`On ${order.land}, as ${order.receiveSymbol}. Add it privately so where it goes next stays hidden.`}
              </T>
            </View>
          </View>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 }}>
            <Image source={logo} style={{ width: 28, height: 28, borderRadius: 8 }} />
            <T size={14} tone="soft" style={{ flex: 1 }}>
              {`${order.amount} ${order.symbol} from ${order.from}`}
            </T>
            <Elapsed since={order.at} />
          </View>
        )}
        {ended
          ? null
          : stages.map((s, i) => {
              const state = i < at ? 'done' : i === at ? 'now' : 'next';
              return (
                <Animated.View key={s} entering={FadeIn.delay(i * 60)} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12 }}>
                  <View style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
                    {state === 'done' ? (
                      <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: p.seal, alignItems: 'center', justifyContent: 'center' }}>
                        <Icon name="check" size={14} color="#FFFFFF" />
                      </View>
                    ) : state === 'now' ? (
                      <Orbit size={26} />
                    ) : (
                      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: p.line }} />
                    )}
                  </View>
                  <T size={16} weight={state === 'now' ? 'medium' : 'regular'} tone={state === 'next' ? 'faint' : 'text'}>
                    {s}
                  </T>
                </Animated.View>
              );
            })}
        <View style={{ marginTop: 14, gap: 10 }}>
          {ended ? (
            <>
              <Button label="Add it privately" onPress={() => onAddPrivately({ chainId: order.landChainId, token: order.landToken })} />
              <Button label="Later" kind="secondary" onPress={onClose} />
            </>
          ) : (
            <Button label="Keep it in the background" kind="secondary" onPress={onClose} />
          )}
        </View>
      </View>
    </Tray>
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

/** The source an open order came from, so it can be picked up again. */
export const sourceOf = (o: OpenBridge) => bridgeSource(o.from);
