/**
 * A private swap with real money on (web Swap tab, lib/vaultSwapRun): one coin in
 * the private balance for another on the same network, through the Gloam relay,
 * so nobody can see who swapped. The coins and amounts are public, like any trade
 * on the exchange it goes through.
 *
 * The quote updates as the amount is typed and is held to the SDK's stops (price
 * impact, the peg between dollar coins, the refund fitting the vault's limit);
 * a stop says what would pass. "Next" proves the swap on this phone and dry-runs
 * the router's call before the review shows anything. A note larger than the
 * amount is split first, and the swap of that piece is proved once it lands.
 * Sending happens only with MONEY_SEND_LIVE on.
 */
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { formatUnits, parseUnits } from 'viem';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Keypad, nextAmount, TypedAmount } from '@/components/Keypad';
import { DotMatrix, Orbit } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import { BIO_NAME } from '@/data/platform';
import type { MoneyToken } from '@/money/config';
import { useMoney } from '@/money/MoneyProvider';
import type { SwapStop } from '@/money/prover/types';
import { feePercent, type Pot } from '@/money/spend';
import type { SwapPlan, SwapQuoteView, SwapResult } from '@/money/swap';
import { tokenLogo } from '@/money/tokenLogo';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Step = 'amount' | 'checking' | 'review' | 'swapping' | 'checked' | 'done';

/** A swap's "from": a pot with money on a network where swaps run, and the coins it can go to there. */
type From = { pot: Pot; to: MoneyToken[] };

/** A token amount, two decimals, cut down; dust shows as <0.01. */
function two(v: bigint, decimals: number): string {
  if (v > 0n && v * 100n < 10n ** BigInt(decimals)) return '<0.01';
  const [whole, frac = ''] = formatUnits(v, decimals).split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}


export function SwapFlow({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { prefs, startNetwork, hidden } = useSession();
  const { pots: readPots, swapCoins, quoteSwap, planSwap, swap } = useMoney();
  const [step, setStep] = useState<Step>('amount');
  const [froms, setFroms] = useState<From[] | null>(null);
  const [readError, setReadError] = useState(false);
  const [at, setAt] = useState(0);
  const [toAt, setToAt] = useState(0);
  const [typed, setTyped] = useState('0');
  const [shake, setShake] = useState(0);
  /** The last quote's answer, for the inputs it was asked with. */
  const [got, setGot] = useState<{ key: string; quote: SwapQuoteView | null; stop: SwapStop | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [plan, setPlan] = useState<SwapPlan | null>(null);
  const [result, setResult] = useState<SwapResult | null>(null);
  const [denied, setDenied] = useState(0);

  // What there is to swap: pots on networks where swaps run, each with the coins it can go to.
  // Read once: both functions are rebuilt on every balance refresh, and a re-read would reset the pick.
  const canRead = Boolean(readPots && swapCoins);
  useEffect(() => {
    if (!readPots || !swapCoins) return;
    let live = true;
    (async () => {
      const list = (await readPots()).filter((x) => x.largestWei > 0n);
      const byNet = new Map<number, MoneyToken[]>();
      for (const chainId of new Set(list.map((x) => x.net.chainId))) byNet.set(chainId, await swapCoins(chainId).catch(() => []));
      const usable: From[] = [];
      for (const pot of list) {
        const coins = byNet.get(pot.net.chainId) ?? [];
        if (!coins.some((t) => t.address.toLowerCase() === pot.token.address.toLowerCase())) continue;
        const to = coins.filter((t) => t.address.toLowerCase() !== pot.token.address.toLowerCase());
        if (to.length) usable.push({ pot, to });
      }
      return usable;
    })().then(
      (usable) => {
        if (!live) return;
        setFroms(usable);
        const i = usable.findIndex((x) => x.pot.net.name === startNetwork);
        setAt(Math.max(0, i));
      },
      () => live && setReadError(true),
    );
    return () => {
      live = false;
    };
  }, [canRead]); // eslint-disable-line react-hooks/exhaustive-deps

  const from = froms?.[at] ?? null;
  const pot = from?.pot ?? null;
  const to = from ? (from.to[toAt % from.to.length] ?? null) : null;
  const amount = (() => {
    if (!pot) return 0n;
    try {
      return parseUnits(typed, pot.token.decimals);
    } catch {
      return 0n;
    }
  })();
  const over = pot ? amount > pot.largestWei : false;
  // What the quote is for; nothing to quote while the amount is empty or too much.
  const key = pot && to && amount > 0n && !over ? `${pot.net.chainId}:${pot.token.address}:${to.address}:${amount}` : null;
  const answer = got && got.key === key ? got : null;
  const quote = answer?.quote ?? null;
  const stop = answer?.stop ?? null;
  const quoting = Boolean(key) && !answer;

  // The quote follows the amount, a moment after typing stops.
  useEffect(() => {
    if (step !== 'amount' || !quoteSwap || !pot || !to || !key) return;
    let live = true;
    const t = setTimeout(() => {
      quoteSwap({ chainId: pot.net.chainId, from: pot.token.symbol, to: to.symbol, amountWei: amount }).then(
        (q) => live && setGot({ key, quote: q.quote, stop: q.stop }),
        (e) => live && setGot({ key, quote: null, stop: { code: 'quote_failed', message: e instanceof Error ? e.message : String(e) } }),
      );
    }, 450);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'checking' || !pot || !to || !quote || !planSwap) return;
    let live = true;
    planSwap({ chainId: pot.net.chainId, from: pot.token.symbol, to: to.symbol, amountWei: amount, quote }).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setProblem(made.dryRun.ok ? null : (made.dryRun.detail ?? 'The network says this would fail.'));
        setStep('review');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('amount');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'swapping' || !plan || !swap) return;
    let live = true;
    swap(plan).then(
      (r) => {
        if (!live) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setResult(r);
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

  if (!froms || !pot || !to) {
    return (
      <Tray title="Swap" stepKey="loading" onClose={onClose}>
        {!froms && !readError ? (
          <View style={{ alignItems: 'center', paddingVertical: 32 }}>
            <Orbit size={36} />
          </View>
        ) : readError ? (
          <T size={14} tone="danger" announce style={{ marginTop: 16 }}>
            {"Couldn't read your balance. Check your connection and try again."}
          </T>
        ) : (
          <View style={{ marginTop: 16, padding: 16, borderRadius: 18, backgroundColor: p.surface, gap: 4 }}>
            <T size={16} weight="medium">
              Nothing to swap yet
            </T>
            <T size={14} tone="soft">
              Private swaps run on Robinhood Chain and Tempo. Add money there, then come back.
            </T>
          </View>
        )}
      </Tray>
    );
  }

  const sym = pot.token.symbol;
  const coinChip = (t: MoneyToken, onPress: (() => void) | undefined, label: string) => {
    const logo = tokenLogo(t.symbol);
    return (
      <Press
        haptic="select"
        disabled={!onPress}
        onPress={onPress}
        accessibilityLabel={label}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 4, paddingRight: 10, height: 32, borderRadius: 16, backgroundColor: p.surface }}>
        <View>
          {logo ? (
            <Image source={logo} style={{ width: 24, height: 24, borderRadius: 12 }} />
          ) : (
            <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: p.line, alignItems: 'center', justifyContent: 'center' }}>
              <T size={9} weight="medium">
                {t.symbol.slice(0, 3)}
              </T>
            </View>
          )}
          <Image source={networkNamed(pot.net.name).logo} style={{ position: 'absolute', right: -3, bottom: -3, width: 12, height: 12, borderRadius: 4, borderWidth: 1, borderColor: p.surface }} />
        </View>
        <T size={14} weight="medium">
          {t.symbol}
        </T>
      </Press>
    );
  };

  if (step === 'amount') {
    const fitsIn = stop?.maxIn ?? stop?.fitsIn ?? null;
    const ready = amount > 0n && !over && Boolean(quote) && !stop && !quoting;
    return (
      <Tray title="Swap" stepKey="amount" onClose={onClose}>
        <View style={{ paddingTop: 18 }}>
          <TypedAmount value={typed} shakeKey={shake} prefix={pot.stable ? '$' : ''} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 6 }}>
            {coinChip(
              pot.token,
              froms.length > 1
                ? () => {
                    setAt((i) => (i + 1) % froms.length);
                    setToAt(0);
                  }
                : undefined,
              `From ${sym} on ${pot.net.name}`,
            )}
            <Icon name="exchange" size={16} color={p.textSoft} />
            {coinChip(to, from!.to.length > 1 ? () => setToAt((i) => (i + 1) % from!.to.length) : undefined, `To ${to.symbol}`)}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 10 }}>
            <T size={14} tone={over ? 'danger' : 'faint'}>
              {over ? `Up to ${two(pot.largestWei, pot.token.decimals)} in one swap` : hidden ? 'Balance hidden' : `${two(pot.largestWei, pot.token.decimals)} ${sym} on ${pot.net.name}`}
            </T>
            <Press
              haptic="select"
              hitSlop={8}
              accessibilityLabel="Use the most you can"
              onPress={() => setTyped(two(pot.largestWei, pot.token.decimals).replace('<0.01', '0'))}
              style={{ paddingHorizontal: 12, height: 32, borderRadius: 16, justifyContent: 'center', backgroundColor: p.surface }}>
              <T size={12} weight="medium">
                Max
              </T>
            </Press>
          </View>
          <View style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 8, paddingHorizontal: 8 }}>
            {quoting ? (
              <DotMatrix size={22} />
            ) : stop ? (
              <View style={{ alignItems: 'center', gap: 6 }}>
                <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
                  {stop.message}
                </T>
                {fitsIn && BigInt(fitsIn) > 0n ? (
                  <Press
                    haptic="select"
                    onPress={() => setTyped(two(BigInt(fitsIn), pot.token.decimals).replace('<0.01', '0'))}
                    style={{ paddingHorizontal: 12, height: 28, borderRadius: 14, justifyContent: 'center', backgroundColor: p.surface }}>
                    <T size={12} weight="medium">
                      {`Use ${two(BigInt(fitsIn), pot.token.decimals)} ${sym}`}
                    </T>
                  </Press>
                ) : null}
              </View>
            ) : quote ? (
              <T size={14} tone="soft">
                {hidden ? `You get ${to.symbol}` : `You get about ${two(quote.amountOut, to.decimals)} ${to.symbol}`}
              </T>
            ) : problem ? (
              <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
                {problem}
              </T>
            ) : null}
          </View>
          <Keypad
            onKey={(k) => {
              const n = nextAmount(typed, k);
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
              kind={ready ? 'primary' : 'secondary'}
              onPress={() => {
                if (!ready) {
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                  setShake((s) => s + 1);
                  return;
                }
                setProblem(null);
                setStep('checking');
              }}
            />
          </View>
        </View>
      </Tray>
    );
  }

  if (step === 'checking') {
    return (
      <Tray title="" stepKey="checking" onClose={onClose} locked>
        <View style={{ alignItems: 'center', paddingVertical: 26, gap: 18 }}>
          <DotMatrix size={84} />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T size={20} weight="bold">
              Sealing the swap
            </T>
            <T size={14} tone="soft">
              On this phone, a few seconds
            </T>
          </View>
        </View>
      </Tray>
    );
  }

  if ((step === 'review' || step === 'swapping') && plan) {
    const gets = plan.swap ? BigInt(plan.swap.amountOut) : plan.quote.amountOut;
    return (
      <Tray title="Review" stepKey="review" onClose={onClose} onBack={step === 'swapping' ? undefined : () => setStep('amount')} locked={step === 'swapping'}>
        <View style={{ alignItems: 'center', paddingTop: 14, gap: 6 }}>
          <T size={14} tone="soft">
            You get about
          </T>
          <T size={36} weight="light">
            {`${two(gets, to.decimals)} ${to.symbol}`}
          </T>
        </View>
        <View style={{ marginTop: 18, borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
          <Line label="You give" value={`${two(plan.amountWei, pot.token.decimals)} ${sym}`} />
          <Line label="Fee" value={`${feePercent(plan.quote.feeBps)} vault fee, plus the pool's`} />
          {plan.quote.impactBps != null && plan.quote.impactBps >= 50 ? <Line label="Price impact" value={`${(plan.quote.impactBps / 100).toFixed(2)}%`} /> : null}
          <Line label="Checked" value={plan.dryRun.ok ? (plan.mode === 'split' ? 'Step one goes through' : `Goes through on ${pot.net.name}`) : 'Would fail'} last />
        </View>
        {plan.mode === 'split' ? (
          <T size={12} tone="faint" style={{ marginTop: 10, textAlign: 'center', paddingHorizontal: 8 }}>
            This sets the amount aside first, then swaps it. Two steps, about a minute.
          </T>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, justifyContent: 'center', marginVertical: 14, paddingHorizontal: 4 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 7, backgroundColor: p.seal }} />
          <T size={14} tone="seal" style={{ flexShrink: 1 }}>
            Nobody can see it was you.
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
        {step === 'swapping' ? (
          <View style={{ alignItems: 'center', gap: 8, paddingVertical: 8 }}>
            <DotMatrix size={40} />
            <T size={14} tone="soft">
              {plan.mode === 'split' ? 'Setting it aside, then swapping' : 'Swapping privately'}
            </T>
          </View>
        ) : plan.dryRun.ok ? (
          <SlideToConfirm
            key={denied}
            label="Slide to swap"
            onDone={async () => {
              if (prefs.faceId && !(await confirmWithBiometrics('Confirm this swap'))) {
                setDenied((d) => d + 1);
                return;
              }
              setProblem(null);
              setStep(MONEY_SEND_LIVE ? 'swapping' : 'checked');
            }}
          />
        ) : (
          <Button label="Back" kind="secondary" onPress={() => setStep('amount')} />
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
            {`The proofs were made on this phone and ${pot.net.name} accepted them in a dry run. Sending is off in this build, so nothing was swapped.`}
          </T>
        </View>
        <View style={{ marginTop: 18 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  const refunded = Boolean(result?.refunded);
  return (
    <Tray bare stepKey="done" onClose={onClose}>
      <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
        <Seal done size={76} />
        <T size={20} weight="bold">
          {refunded ? 'Swap refunded' : 'Swapped'}
        </T>
        <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
          {refunded
            ? `The swap didn't go, so ${two(result!.amountOutWei, pot.token.decimals)} ${sym} came back to your private balance.`
            : result
              ? `${two(result.amountOutWei, to.decimals)} ${to.symbol} is in your private balance.`
              : 'It shows in your balance once it lands.'}
        </T>
      </View>
      <View style={{ marginTop: 18 }}>
        <Button label="Done" onPress={onClose} />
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
