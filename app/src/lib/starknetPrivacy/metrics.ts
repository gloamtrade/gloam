/**
 * Gloam on Starknet in /admin: the figures the dashboard shows for Starknet
 * next to the EVM networks and Solana, worked out from what Starknet itself
 * shows. Pure, so the server builds them (lib/starknetPrivacy/metricsServer)
 * and the admin page adds them to the mainnet totals (withStarknet). Only
 * read while NEXT_PUBLIC_STARKNET_ENABLED is on, on mainnet.
 *
 * Gloam's relay sends every pool transaction (lib/starknetPrivacy/relayPolicy),
 * so its history is Gloam's activity on Starknet (metricsParse reads each
 * one). What counts, and what it is called:
 *  - Accounts opened: private accounts set up through the relay (free).
 *  - Deposits: money a private account put into the pool, with the amount the
 *    chain shows. A bring-in when Circle minted it into that account from
 *    another chain just before (the mint, then its add), an add from a wallet
 *    otherwise.
 *  - Private payments: counted per transaction, never summed: the amount is hidden.
 *  - Cash-outs: the wallet paid and the amount, which the chain shows; to
 *    another chain through Circle, the amount burned for it, and no wallet.
 *  - Fees: what the relay was paid, as charged: its fee inside each proof,
 *    and Circle bring-in and burn fees. USDC counts as $1.
 *  - Net in: everything put into the pool, less everything taken out
 *    (cash-outs and the fees inside the proofs). What Gloam's users hold sits
 *    in Starknet's canonical pool, which every app shares, so it can't be
 *    read; this is the closest true figure, and it is named for what it is.
 */
import { formatUnits, parseUnits } from "viem";
import type { ActivityKind, CombinedMetrics, DayRow, FeeRow, NetworkRevenue, RecentRow, RevenueDay, Windowed } from "@/lib/onchainMetrics";
import { withSideNetwork, type FeedRow } from "@/lib/solanaRings/metrics";
import { STARKNET_ENABLED, STARKNET_NETWORK, starknetConfig } from "./config";

/** The admin reads Starknet only on a mainnet build with Starknet on. */
export const STARKNET_ADMIN_ON = STARKNET_ENABLED && STARKNET_NETWORK === "mainnet";

/** Starknet as the admin names it. */
export const STARKNET_ADMIN_NAME = "Starknet";

/** An amount of one token: its address and the raw amount. */
export type SnFlow = { t: string; v: string };

/**
 * One relay transaction, as kept between reads (transactions never change).
 * metricsParse reads open, add, pay, cashout, mint, deploy, other and failed;
 * starknetFigures turns an add that follows a mint into a bring.
 */
export type SnKind = "open" | "add" | "bring" | "pay" | "cashout" | "mint" | "deploy" | "other" | "failed";

export type SnEvent = {
  /** The transaction hash. */
  tx: string;
  k: SnKind;
  /** Unix seconds; 0 when unknown. */
  ts: number;
  block: number;
  /** The private account: set up (open), that put money in (add), that Circle minted to (mint), deployed (deploy). */
  acct?: string;
  /** The wallet a cash-out paid; none through Circle. */
  w?: string;
  /** The token added, cashed out or minted. */
  t?: string;
  /** Its raw amount. */
  v?: string;
  /** A cash-out to another chain through Circle. */
  cctp?: true;
  /** Paid to Gloam's relay in this transaction: Gloam's fees. */
  fee?: SnFlow[];
  /** Put into the pool (Deposit). */
  poolIn?: SnFlow[];
  /** Taken out of the pool (every Withdrawal, the relay's fee included). */
  poolOut?: SnFlow[];
};

export type StarknetAssetRow = {
  token: string;
  symbol: string;
  stable: boolean;
  decimals: number;
  /** Whole units, full precision; shown cut down to two places. */
  added: string;
  addCount: number;
  broughtIn: string;
  bringCount: number;
  cashedOut: string;
  cashoutCount: number;
  /** Paid to Gloam's relay. */
  fees: string;
  feeCount: number;
};

/** A Starknet row in the admin's latest-activity feed. */
export type StarknetFeedRow = Omit<RecentRow, "network" | "kind"> & {
  network: "starknet";
  kind: ActivityKind | "opened";
  /** Said plainly: "Brought in", "Added from a wallet", "Account opened". */
  title: string;
};

/** Any row of the admin's latest-activity feed: an EVM network's, Solana's or Starknet's. */
export type AdminFeedRow = FeedRow | StarknetFeedRow;

export type StarknetMetrics = {
  key: "starknet";
  label: string;
  /** Every relay address read; the first is the one in use, linked on the card. */
  relays: string[];
  pool: string;
  accountsOpened: number;
  /** Adds and bring-ins. */
  deposits: number;
  adds: number;
  bringIns: number;
  transfers: number;
  /** Every cash-out, to another chain through Circle included. */
  cashouts: number;
  cctpCashouts: number;
  /** Private accounts that put money in. */
  depositors: number;
  /** Wallets paid by a cash-out on Starknet (none through Circle). */
  cashoutWallets: number;
  activeWallets: number;
  /** Put in, less taken out (cash-outs and the fees inside the proofs), priced. Not what is held. */
  netInUsd: number;
  assets: StarknetAssetRow[];
  firstActivity: number | null;
  lastActivity: number | null;
  /** Aligned with the EVM side's `daily` (14 days). */
  daily: DayRow[];
  /** Aligned with the EVM mainnet side's `sinceLaunch`. */
  sinceLaunch: DayRow[];
  /** Private accounts that put money in, and wallets paid by a cash-out, over the windows. */
  users: Windowed;
  /** Volume, transactions and Gloam's fees as charged. */
  revenue: NetworkRevenue;
  recent: StarknetFeedRow[];
  /** The newest block read with a relay transaction in it; null before any. */
  lastBlock: number | null;
  readMs: number;
  /** Set when the last read failed; the figures are then the last ones read. */
  error: string | null;
};

const RECENT_KEEP = 25;
const STABLE = new Set(["USDC", "USDT"]);

type AssetInfo = { symbol: string; decimals: number; stable: boolean };

/** The listed token at `address` on mainnet, else a short address that is never priced. */
export function snAsset(address: string): AssetInfo {
  const t = starknetConfig("mainnet").tokens.find((x) => {
    try {
      return BigInt(x.address) === BigInt(address);
    } catch {
      return false;
    }
  });
  if (t) return { symbol: t.symbol, decimals: t.decimals, stable: STABLE.has(t.symbol) };
  return { symbol: `${address.slice(0, 6)}…${address.slice(-4)}`, decimals: 0, stable: false };
}

const day = (tsSec: number) => new Date(tsSec * 1000).toISOString().slice(0, 10);
const zero = (): Windowed => ({ d1: 0, d7: 0, d30: 0, all: 0 });
const big = (v: string | undefined) => {
  try {
    return BigInt(v ?? "0");
  } catch {
    return 0n;
  }
};

export type StarknetInput = {
  relays: string[];
  pool: string;
  /** What the relay sent, any order. */
  events: SnEvent[];
  /** The EVM side's day lists, so the rows line up. */
  days: string[];
  revenueDays: string[];
  launchDays: string[];
  lastBlock: number | null;
  readMs: number;
  error: string | null;
  nowSec?: number;
};

/** Starknet's figures from what was read. */
export function starknetFigures(input: StarknetInput): StarknetMetrics {
  const now = input.nowSec ?? Math.floor(Date.now() / 1000);
  const cut = { d1: now - 86_400, d7: now - 7 * 86_400, d30: now - 30 * 86_400 };
  const add = (w: Windowed, ts: number, v: number) => {
    w.all += v;
    if (!ts) return;
    if (ts >= cut.d30) w.d30 += v;
    if (ts >= cut.d7) w.d7 += v;
    if (ts >= cut.d1) w.d1 += v;
  };

  const seen = new Set<string>();
  const all: SnEvent[] = [];
  for (const e of input.events) {
    if (seen.has(e.tx)) continue;
    seen.add(e.tx);
    all.push(e);
  }
  all.sort((a, b) => a.ts - b.ts || a.block - b.block);

  // An add right after Circle minted into the same account is that money brought in.
  const minted = new Map<string, number>();
  const counted: SnEvent[] = [];
  for (const e of all) {
    if (e.k === "failed" || e.k === "other") continue;
    if (e.k === "mint" && e.acct) minted.set(e.acct, (minted.get(e.acct) ?? 0) + 1);
    if (e.k === "add" && e.acct && (minted.get(e.acct) ?? 0) > 0) {
      minted.set(e.acct, minted.get(e.acct)! - 1);
      counted.push({ ...e, k: "bring" });
    } else counted.push(e);
  }

  const counts = { open: 0, add: 0, bring: 0, pay: 0, cashout: 0, cctp: 0 };
  const depositors = new Set<string>();
  const cashoutWallets = new Set<string>();
  type Row = { info: AssetInfo; add: bigint; addN: number; bring: bigint; bringN: number; out: bigint; outN: number; fee: bigint; feeN: number; feeUsd: number | null };
  const assets = new Map<string, Row>();
  const row = (t: string) => {
    let r = assets.get(t);
    if (!r) {
      r = { info: snAsset(t), add: 0n, addN: 0, bring: 0n, bringN: 0, out: 0n, outN: 0, fee: 0n, feeN: 0, feeUsd: 0 };
      assets.set(t, r);
    }
    return r;
  };
  const unpriced = new Set<string>();
  /** Dollars for a raw amount of a token, or null with no price (only dollar stablecoins are priced). */
  const usdOf = (t: string, raw: bigint): number | null => {
    const info = snAsset(t);
    if (!info.stable) {
      if (raw > 0n) unpriced.add(info.symbol);
      return null;
    }
    return Number(formatUnits(raw, info.decimals));
  };
  const deposits = zero();
  const cashouts = zero();
  const fees = zero();
  const txs = zero();
  const users = { d1: new Set<string>(), d7: new Set<string>(), d30: new Set<string>(), all: new Set<string>() };
  const mkDay = (d: string) => ({ day: d, deposits: 0, transfers: 0, cashouts: 0, trades: 0, wallets: new Set<string>() });
  const daily = new Map(input.days.map((d) => [d, mkDay(d)]));
  const launch = new Map(input.launchDays.map((d) => [d, mkDay(d)]));
  const revDaily = new Map(input.revenueDays.map((d) => [d, { day: d, feesUsd: 0, depositUsd: 0, cashoutUsd: 0, txs: 0, wallets: new Set<string>() }]));
  let first: number | null = null;
  let last: number | null = null;
  let netIn = 0;

  for (const e of counted) {
    const d = e.ts ? day(e.ts) : null;
    const rd = d ? revDaily.get(d) : undefined;

    // Gloam's fees, whatever the transaction was; and the pool's flows, for net in.
    for (const f of e.fee ?? []) {
      const raw = big(f.v);
      const r = row(f.t);
      r.fee += raw;
      r.feeN++;
      const usd = usdOf(f.t, raw);
      if (usd == null) {
        r.feeUsd = null;
        continue;
      }
      if (r.feeUsd != null) r.feeUsd += usd;
      add(fees, e.ts, usd);
      if (rd) rd.feesUsd += usd;
    }
    for (const f of e.poolIn ?? []) netIn += usdOf(f.t, big(f.v)) ?? 0;
    for (const f of e.poolOut ?? []) netIn -= usdOf(f.t, big(f.v)) ?? 0;

    if (e.k === "open") {
      counts.open++;
      continue;
    }
    if (e.k !== "add" && e.k !== "bring" && e.k !== "pay" && e.k !== "cashout") continue;
    counts[e.k]++;
    if (e.k === "cashout" && e.cctp) counts.cctp++;
    if (e.ts) {
      first = first == null ? e.ts : Math.min(first, e.ts);
      last = last == null ? e.ts : Math.max(last, e.ts);
    }
    // Who a figure is about: the private account that put money in, the wallet a cash-out paid.
    const who = e.k === "add" || e.k === "bring" ? e.acct : e.k === "cashout" ? e.w : undefined;
    if (who && (e.k === "add" || e.k === "bring")) depositors.add(who);
    if (who && e.k === "cashout") cashoutWallets.add(who);

    add(txs, e.ts, 1);
    for (const rows of [daily, launch]) {
      const r = d ? rows.get(d) : undefined;
      if (!r) continue;
      if (e.k === "pay") r.transfers++;
      else if (e.k === "cashout") r.cashouts++;
      else r.deposits++;
      if (who) r.wallets.add(who);
    }
    if (rd) {
      rd.txs++;
      if (who) rd.wallets.add(who);
    }
    if (who) {
      users.all.add(who);
      if (e.ts >= cut.d30) users.d30.add(who);
      if (e.ts >= cut.d7) users.d7.add(who);
      if (e.ts >= cut.d1) users.d1.add(who);
    }

    if (e.k === "pay" || !e.t) continue;
    const raw = big(e.v);
    const r = row(e.t);
    if (e.k === "add") {
      r.add += raw;
      r.addN++;
    } else if (e.k === "bring") {
      r.bring += raw;
      r.bringN++;
    } else {
      r.out += raw;
      r.outN++;
    }
    const usd = usdOf(e.t, raw);
    if (usd == null) continue;
    if (e.k === "cashout") {
      add(cashouts, e.ts, usd);
      if (rd) rd.cashoutUsd += usd;
    } else {
      add(deposits, e.ts, usd);
      if (rd) rd.depositUsd += usd;
    }
  }

  const dayRows = (rows: Map<string, ReturnType<typeof mkDay>>, list: string[]): DayRow[] =>
    list.map((d) => {
      const { wallets, ...rest } = rows.get(d)!;
      return { ...rest, activeWallets: wallets.size };
    });

  const units = (raw: bigint, decimals: number) => formatUnits(raw, decimals);
  const assetRows: StarknetAssetRow[] = [...assets.entries()].map(([token, r]) => ({
    token,
    symbol: r.info.symbol,
    stable: r.info.stable,
    decimals: r.info.decimals,
    added: units(r.add, r.info.decimals),
    addCount: r.addN,
    broughtIn: units(r.bring, r.info.decimals),
    bringCount: r.bringN,
    cashedOut: units(r.out, r.info.decimals),
    cashoutCount: r.outN,
    fees: units(r.fee, r.info.decimals),
    feeCount: r.feeN,
  }));
  // The relay is paid at once, so nothing waits to be collected.
  const feeRows: FeeRow[] = [...assets.entries()]
    .filter(([, r]) => r.feeN > 0)
    .map(([asset, r]) => ({
      asset,
      symbol: r.info.symbol,
      earned: units(r.fee, r.info.decimals),
      earnedUsd: r.feeUsd,
      count: r.feeN,
      owed: "0",
      owedUsd: 0,
      collected: units(r.fee, r.info.decimals),
    }));

  const revenue: NetworkRevenue = {
    // A flat fee in tokens, not a share of the amount.
    feeBps: null,
    feeRecipient: input.relays[0] ?? null,
    fees,
    feeRows,
    owedUsd: 0,
    depositVolume: deposits,
    cashoutVolume: cashouts,
    txs,
    daily: input.revenueDays.map((d) => {
      const { wallets, ...rest } = revDaily.get(d)!;
      return { ...rest, wallets: wallets.size } satisfies RevenueDay;
    }),
    unpriced: [...unpriced],
    atToday: [],
  };

  return {
    key: "starknet",
    label: STARKNET_ADMIN_NAME,
    relays: input.relays,
    pool: input.pool,
    accountsOpened: counts.open,
    deposits: counts.add + counts.bring,
    adds: counts.add,
    bringIns: counts.bring,
    transfers: counts.pay,
    cashouts: counts.cashout,
    cctpCashouts: counts.cctp,
    depositors: depositors.size,
    cashoutWallets: cashoutWallets.size,
    activeWallets: new Set([...depositors, ...cashoutWallets]).size,
    netInUsd: netIn,
    assets: assetRows,
    firstActivity: first,
    lastActivity: last,
    daily: dayRows(daily, input.days),
    sinceLaunch: dayRows(launch, input.launchDays),
    users: { d1: users.d1.size, d7: users.d7.size, d30: users.d30.size, all: users.all.size },
    revenue,
    recent: feedRows(counted),
    lastBlock: input.lastBlock,
    readMs: input.readMs,
    error: input.error,
  };
}

const FEED: Partial<Record<SnKind, { kind: StarknetFeedRow["kind"]; title: string }>> = {
  open: { kind: "opened", title: "Account opened" },
  bring: { kind: "deposit", title: "Brought in" },
  add: { kind: "deposit", title: "Added from a wallet" },
  pay: { kind: "transfer", title: "Private payment" },
  cashout: { kind: "cashout", title: "Cash-out" },
};

/** The newest rows for the latest-activity feed: amounts on adds, bring-ins and cash-outs only. */
function feedRows(events: SnEvent[]): StarknetFeedRow[] {
  return events
    .filter((e) => FEED[e.k])
    .slice(-RECENT_KEEP)
    .reverse()
    .map((e) => {
      const f = FEED[e.k]!;
      const title = e.k === "cashout" && e.cctp ? "Cash-out to another chain" : f.title;
      const info = e.t ? snAsset(e.t) : null;
      const moved = info && (e.k === "add" || e.k === "bring" || e.k === "cashout") ? info : null;
      const detail = moved ? `${formatUnits(big(e.v), moved.decimals)} ${moved.symbol}` : title;
      const wallet = e.k === "cashout" ? (e.w ?? null) : e.k === "add" || e.k === "bring" || e.k === "open" ? (e.acct ?? null) : null;
      const row: StarknetFeedRow = { network: "starknet", kind: f.kind, title, tx: e.tx, block: String(e.block), ts: e.ts, wallet, detail };
      if (moved) {
        // only dollar stablecoins are priced on Starknet, as in its money figures
        row.asset = moved.symbol;
        row.usd = moved.stable ? Number(formatUnits(big(e.v), moved.decimals)) : null;
      }
      return row;
    });
}

/**
 * The mainnet totals with Starknet in: counts, wallets, money in and out,
 * Gloam's fees and every day row. Starknet's accounts are felts, never one
 * of the EVM side's 20-byte addresses, so the wallet sets add up. What the
 * vaults hold is left as it was: Gloam's share of Starknet's shared pool
 * can't be read (Starknet's card shows its net in instead).
 */
export function withStarknet(agg: CombinedMetrics, sn: StarknetMetrics): CombinedMetrics {
  return withSideNetwork(agg, sn);
}

/** Everything that came in of one asset, added and brought in together, in whole units. */
export function snDeposited(a: StarknetAssetRow): string {
  try {
    return formatUnits(parseUnits(a.added, a.decimals) + parseUnits(a.broughtIn, a.decimals), a.decimals);
  } catch {
    return a.added;
  }
}

/** A Starknet contract or account on an explorer. */
export function snAccountUrl(address: string): string {
  return `https://voyager.online/contract/${encodeURIComponent(address)}`;
}

/** A Starknet transaction on an explorer. */
export function snTxUrl(hash: string): string {
  return `https://voyager.online/tx/${encodeURIComponent(hash)}`;
}
