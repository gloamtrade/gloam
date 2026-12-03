/**
 * Development and test builds only: the real-money flows (send, cash out, swap,
 * @name, proof of funds, claim a link) rendered against a stand-in money layer with sample pots
 * and made-up answers, so how they look can be checked on a simulator without an
 * account. Nothing here reaches a chain or the relay.
 */
import { Redirect, Stack } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { parseUnits } from 'viem';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { ClaimFlow } from '@/flows/ClaimFlow';
import { ReceiveFlow } from '@/flows/ReceiveFlow';
import { LiveSendFlow } from '@/flows/LiveSendFlow';
import { NameFlow } from '@/flows/NameFlow';
import { ProveFundsFlow } from '@/flows/ProveFundsFlow';
import { SwapFlow } from '@/flows/SwapFlow';
import { MONEY_NETWORKS } from '@/money/config';
import { BridgeInFlow, type BridgeApi } from '@/flows/BridgeIn';
import { bridgeSource, type BridgeQuote } from '@/money/bridgeIn';
import { crossChainDestination } from '@/money/crossChain';
import { LiveBackupTray } from '@/flows/LiveBackupTray';
import { MoneyPreview } from '@/money/MoneyProvider';
import type { NamePlan, NameQuote } from '@/money/nameClaim';
import type { Pot } from '@/money/spend';
import type { SwapPlan, SwapQuoteView } from '@/money/swap';
import { usePalette } from '@/theme';

type Open = null | 'send' | 'cashout' | 'swap' | 'swap-short' | 'name' | 'name-short' | 'prove' | 'claim' | 'receive' | 'bridge-arb' | 'bridge-sol' | 'link-request' | 'link-open' | 'link-claim' | 'backup' | 'backup-nopk';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rh = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
const tempo = MONEY_NETWORKS.find((n) => n.chainId === 4217)!;
const usdg = rh.stables[0];
const gloam = rh.priced.find((t) => t.symbol === 'GLOAM')!;
const usdce = tempo.stables[0];

function pot(net: typeof rh, token: typeof usdg, units: string, largest?: string): Pot {
  const total = parseUnits(units, token.decimals);
  return { net, token, stable: net.stables.includes(token), totalWei: total, largestWei: largest ? parseUnits(largest, token.decimals) : total, waitingWei: 0n };
}

/**
 * A stand-in bridge: an order that fits whatever was asked, an address nobody
 * should pay (it is shown on a dev screen), and a status that walks from
 * waiting to done over three checks.
 */
function fakeBridge(): BridgeApi {
  let checks = 0;
  return {
    quote: async (a) => {
      await wait(900);
      const amount = a.amount.trim();
      const out = a.coin.stable ? (Number(amount) * 0.9987).toFixed(6) : '61.2';
      const q: BridgeQuote = {
        requestId: `0x${'5e'.repeat(32)}`,
        depositAddress: a.from.kind === 'svm' ? 'DepositXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX' : '0x00000000000000000000000000000000DeadBeef',
        tx: null,
        send: { amount, symbol: a.coin.symbol, chain: a.from.name, chainId: a.from.id, usd: a.coin.stable ? Number(amount) : 61.4 },
        receive: { amount: out, minimum: (Number(out) * 0.995).toFixed(6), symbol: a.land.symbol, chain: a.land.name },
        feeUsd: 0.03,
        appFee: null,
        timeSec: a.from.kind === 'svm' ? 25 : 12,
        bitcoin: false,
      };
      return q;
    },
    status: async () => {
      checks += 1;
      return { stage: checks < 2 ? 'waiting' : checks < 3 ? 'moving' : 'done', outTx: null };
    },
  };
}

/** A real-shaped Gloam address for a key nobody holds: the flows accept it, and nothing sent to it could ever be received. */
const PREVIEW_PAYEE = 'gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEVK8X_q8gUeHruq-BssKWsonXc47smgbnZKsTlx2xhcCxuUooUwd4hsGoGdgRG04r257IBKToZNKS-AGJIYZuhg';

/** The stand-in: sample pots, a quote that follows the amount, a plan that checks out. */
function fakeMoney(gloamUnits: string) {
  const pots = [pot(rh, usdg, '250', '180'), pot(rh, gloam, gloamUnits), pot(tempo, usdce, '40')];
  return {
    depositAddress: '0x4c1D000000000000000000000000000000007e1a',
    receiveTag: 'gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEpreview7x5Ag',
    makeRequest: async () => (await wait(900), 'https://www.gloam.trade/r#preview8Kd93LmQ2x'),
    pots: async () => (await wait(400), pots),
    swapCoins: async (chainId: number) => (chainId === 4663 ? [usdg, gloam] : chainId === 4217 ? [...tempo.stables] : []),
    quoteSwap: async (q: { from: string; to: string; amountWei: bigint }) => {
      await wait(700);
      if (q.amountWei > parseUnits('150', 6) && q.from === 'USDG') {
        return { quote: null, stop: { code: 'refund_wont_fit', message: "The vault's limit is too low for this swap's refund note. Swap a smaller amount.", maxIn: parseUnits('150', 6).toString() } };
      }
      const out = q.to === 'GLOAM' ? (q.amountWei * 2_611_858n * 10n ** 12n) / 1_000_000n : (q.amountWei * 994n) / 1000n;
      const quote: SwapQuoteView = { id: 'preview', amountOut: out, feeBps: 50, impactBps: 30, pegBps: null, warnings: [], routerVersion: 2, quotedAt: Date.now() };
      return { quote, stop: null };
    },
    planSwap: async (q: { chainId: number; from: string; to: string; amountWei: bigint; quote: SwapQuoteView }) => {
      await wait(1600);
      const net = MONEY_NETWORKS.find((n) => n.chainId === q.chainId)!;
      const tokens = [...net.stables, ...net.priced];
      return {
        net,
        from: tokens.find((t) => t.symbol === q.from)!,
        to: tokens.find((t) => t.symbol === q.to)!,
        amountWei: q.amountWei,
        quote: q.quote,
        mode: q.amountWei === parseUnits('180', 6) ? 'whole' : 'split',
        swap: null,
        split: null,
        dryRun: { ok: true, detail: null },
      } as unknown as SwapPlan;
    },
    quoteName: async (name: string, years: number): Promise<NameQuote> => {
      await wait(500);
      if (name === 'duke') throw new Error('@duke is taken.');
      const price = parseUnits(String(5 * years), 18);
      return { name, years, price, feeBps: 50, noteWei: price + price / 199n };
    },
    planName: async (quote: NameQuote) => {
      await wait(1500);
      return { net: rh, gloam, quote, mode: 'whole', dryRun: { ok: true, detail: null } } as unknown as NamePlan;
    },
    proveFunds: async (q: { verifier: string }) => {
      await wait(1200);
      return { text: 'gloamfunds1:preview', url: 'https://www.gloam.trade/verify#proof=gloamfunds1:preview', verifier: q.verifier.trim(), notes: 2 };
    },
    planSend: async (q: { to: string }) => {
      await wait(1400);
      const to = q.to.trim();
      return { payee: { label: to.startsWith('@') ? to : `${to.slice(0, 10)}…${to.slice(-4)}` }, dryRun: { ok: true, detail: null } };
    },
    planLink: async () => {
      await wait(1400);
      return { payee: { label: 'a claim link' }, link: { url: 'https://www.gloam.trade/c#preview' }, dryRun: { ok: true, detail: null } };
    },
    // To another chain: a made-up Relay price, 99.4% of what reaches Relay arriving, 99% at least.
    planCashOut: async (q: { to: string; amountWei: bigint; land?: string }) => {
      await wait(1400);
      const fee = (q.amountWei * 50n) / 10_000n;
      const plan = { to: q.to.trim(), fee: { fee, receives: q.amountWei - fee, bps: 50 }, dryRun: { ok: true, detail: null } };
      const dest = crossChainDestination(q.land);
      if (!dest) return plan;
      const scale = 10n ** BigInt(dest.token.decimals - 6);
      const net = (q.amountWei - fee) * scale;
      const crossChain = {
        depositAddress: '0x4c1D000000000000000000000000000000007e1a',
        destination: { id: dest.id, chainId: dest.chainId, chain: dest.chain, symbol: dest.token.symbol, decimals: dest.token.decimals },
        recipient: q.to.trim(),
        refundTo: '0x8E7400000000000000000000000000000000a1b2',
        receive: { amountRaw: ((net * 994n) / 1000n).toString(), minimumRaw: ((net * 990n) / 1000n).toString() },
        feeUsd: 0.04,
      };
      return { ...plan, to: crossChain.depositAddress, crossChain };
    },
    send: async () => wait(1500),
    cashOut: async () => wait(1500),
    // Any gloam.trade/r# link reads as 25 USDG asked for; ending it in "open" leaves the amount to the payer.
    readRequest: async (text: string) => {
      await wait(700);
      if (!text.includes('/r#')) throw new Error('Preview: try gloam.trade/r#preview8Kd93LmQ2x.');
      return { to: PREVIEW_PAYEE, net: rh, token: usdg, amountWei: text.endsWith('open') ? null : parseUnits('25', 6), note: 'Dinner on Friday' };
    },
    // Any gloam.trade/c# link reads as a 25 USDG claim; ending it in "claimed" or "pending" shows those states.
    readClaim: async (text: string) => {
      await wait(800);
      if (!text.includes('/c#')) throw new Error('Preview: try gloam.trade/c#abc, or end it in claimed or pending.');
      const state = text.endsWith('claimed') ? 'claimed' : text.endsWith('pending') ? 'pending' : 'ready';
      return { net: rh, token: usdg, amountWei: parseUnits('25', 6), note: 'Lunch on me', received: {}, state };
    },
    planClaim: async () => {
      await wait(1500);
      return { net: rh, dryRun: { ok: true, detail: null } };
    },
    claim: async () => wait(1500),
  };
}

export default function DevFlows() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState<Open>(null);
  const short = open === 'name-short' || open === 'swap-short';
  // One stand-in per case: the flows' effects key on these functions.
  const money = useMemo(() => fakeMoney(short ? '2' : '1200'), [short]);
  if (!__DEV__ && process.env.EXPO_PUBLIC_DEV_TOOLS !== '1') return <Redirect href="/" />;
  const close = () => setOpen(null);
  const rows: { key: Open; label: string }[] = [
    { key: 'send', label: 'Send' },
    { key: 'cashout', label: 'Cash out' },
    { key: 'swap', label: 'Swap' },
    { key: 'name', label: 'Get your @name' },
    { key: 'name-short', label: '@name, not enough GLOAM' },
    { key: 'prove', label: 'Prove your balance' },
    { key: 'claim', label: 'Claim a link' },
    { key: 'receive', label: 'Receive and request' },
    { key: 'bridge-arb', label: 'Bring over from Arbitrum' },
    { key: 'bridge-sol', label: 'Bring over from Solana' },
    { key: 'link-request', label: 'Opened from a request link' },
    { key: 'link-open', label: 'Request link, no amount' },
    { key: 'link-claim', label: 'Opened from a claim link' },
    { key: 'backup', label: 'Back up, with a passkey' },
    { key: 'backup-nopk', label: 'Back up, no passkey on this phone' },
  ];
  return (
    <MoneyPreview value={money as never}>
      {/* Pushed over Home, so on iOS 26 a sideways drag anywhere would pop it, the slide to confirm included. Edge swipe only. */}
      <Stack.Screen options={{ fullScreenGestureEnabled: false }} />
      <ScrollView style={{ flex: 1, backgroundColor: p.bg }} contentContainerStyle={{ padding: 20, paddingTop: insets.top + 20, gap: 12 }}>
        <T size={20} weight="bold">
          Flow check
        </T>
        <T size={14} tone="soft">
          The real-money flows with sample balances and made-up answers. Nothing here reaches a chain.
        </T>
        <View style={{ gap: 10, marginTop: 6 }}>
          {rows.map((r) => (
            <Button key={r.key} label={r.label} kind="secondary" onPress={() => setOpen(r.key)} />
          ))}
        </View>
      </ScrollView>
      {open === 'send' || open === 'cashout' ? <LiveSendFlow mode={open} onClose={close} /> : null}
      {open === 'swap' || open === 'swap-short' ? <SwapFlow onClose={close} /> : null}
      {open === 'name' || open === 'name-short' ? <NameFlow onClose={close} onSwap={() => setOpen('swap')} /> : null}
      {open === 'prove' ? <ProveFundsFlow onClose={close} /> : null}
      {open === 'claim' ? <ClaimFlow onClose={close} /> : null}
      {open === 'receive' ? <ReceiveFlow onClose={close} onAdd={close} /> : null}
      {open === 'link-request' || open === 'link-open' ? (
        <LiveSendFlow key={open} mode="send" start={`https://www.gloam.trade/r#preview8Kd93LmQ2x${open === 'link-open' ? 'open' : ''}`} onClose={close} />
      ) : null}
      {open === 'link-claim' ? <ClaimFlow start="https://www.gloam.trade/c#previewLunch4Q" onClose={close} /> : null}
      {open === 'backup' || open === 'backup-nopk' ? (
        <MoneyPreview
          key={open}
          value={{ ...(money as object), status: 'nobackup', passkeyBackup: open === 'backup', backUpWithPasskey: () => wait(1500), backUpWithSignature: () => wait(1500) } as never}>
          <LiveBackupTray onClose={close} />
        </MoneyPreview>
      ) : null}
      {open === 'bridge-arb' || open === 'bridge-sol' ? (
        <BridgeInFlow key={open} api={fakeBridge()} from={bridgeSource(open === 'bridge-arb' ? 'Arbitrum' : 'Solana')!} onClose={close} onBack={close} onAddPrivately={close} />
      ) : null}
    </MoneyPreview>
  );
}
