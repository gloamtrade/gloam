/**
 * Sample answers for the partner portal, so its signed-in screens can be looked
 * at on a local build without a wallet or a key store:
 *   /partners/dashboard?sample        an account with keys, codes and activity
 *   /partners/dashboard?sample=new    a new account: no keys, nothing counted yet
 * Development builds only: a production build never reads the flag, so these
 * figures can never show on gloam.trade.
 */
import type { ActivityKind, DayTotals, SourceTotals } from "@/lib/partners";
import type { KeyView, LinkCodeView, PartnerAccount, Stats } from "./client";

export function demoMode(): "full" | "new" | null {
  if (process.env.NODE_ENV === "production" || typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get("sample");
  if (v === null) return null;
  return v === "new" ? "new" : "full";
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WALLET = "0x7A3f0c1E2b9d4F6a8C5e3B1d0F9a7C2e4B6dB5a7" as const;
const zero = (): Record<ActivityKind, number> => ({ private_payment: 0, cash_out: 0, deposit: 0, private_swap: 0 });

function sourceTotals(counts: Partial<Record<ActivityKind, number>> = {}, usd = 0): SourceTotals {
  return {
    counts: { ...zero(), ...counts },
    walletBound: zero(),
    volumeUsdByKind: { ...zero(), cash_out: usd * 0.6, deposit: usd * 0.4 },
    vaultFeeUsdByKind: { ...zero(), cash_out: usd * 0.003 },
    volumeUsd: usd,
    vaultFeeUsd: usd * 0.003,
  };
}

function account(fresh = false): PartnerAccount {
  const now = Date.now();
  return {
    id: "ptn_demo",
    owner: WALLET,
    name: "Acme Pay",
    website: fresh ? null : "https://acmepay.example",
    x: fresh ? null : "acmepay",
    logo: null,
    payout: { robinhood: WALLET },
    fees: fresh ? { privatePaymentCents: 0, cashoutBps: 0, depositBps: 0 } : { privatePaymentCents: 5, cashoutBps: 25, depositBps: 0 },
    feeTo: fresh ? {} : { robinhood: "gloamr2.demo", base: "gloamr2.demo" },
    approvedName: "Acme Pay",
    nameAwaitingApproval: false,
    createdAt: now - 30 * DAY,
    updatedAt: now - 2 * DAY,
  };
}

function keys(fresh: boolean): KeyView[] {
  if (fresh) return [];
  const now = Date.now();
  return [
    { id: "key_1", name: "Production server", env: "live", display: "gloam_live_7f3a…c21e", createdAt: now - 21 * DAY, rotatedAt: null, revokedAt: null, lastUsedAt: now - 4 * 60_000 },
    { id: "key_2", name: "Staging", env: "test", display: "gloam_test_19bd…0a4f", createdAt: now - 25 * DAY, rotatedAt: now - 6 * DAY, revokedAt: null, lastUsedAt: now - 3 * HOUR },
    { id: "key_3", name: "Old laptop", env: "test", display: "gloam_test_a02c…77d1", createdAt: now - 29 * DAY, rotatedAt: null, revokedAt: now - 20 * DAY, lastUsedAt: now - 20 * DAY },
  ];
}

function codes(fresh: boolean): LinkCodeView[] {
  if (fresh) return [];
  const now = Date.now();
  return [
    { code: "acme01", label: "Fund button", createdAt: now - 18 * DAY, createdBy: "partner", expiresAt: null, revokedAt: null, state: "live" },
    { code: "acmetw", label: "Launch thread", createdAt: now - 12 * DAY, createdBy: "partner", expiresAt: null, revokedAt: now - 3 * DAY, state: "revoked" },
  ];
}

/** A steady sample pattern for day `i` days ago: busier lately, quieter at weekends. */
function sampleCount(i: number, base: number[], fresh: boolean): number {
  if (fresh || i > 75) return 0;
  const v = base[i % base.length]! * (i < 30 ? 1 : i < 55 ? 0.6 : 0.3);
  return Math.round(v);
}

/** Every sample fee, whatever days were asked: the all-time total, as the real endpoint gives it. */
function allTimeFees(fresh: boolean, testnet: boolean, tier: "mainnet" | "testnet"): Stats["feesCharged"] {
  let count = 0;
  let usd = 0;
  for (let i = 1; i < 120; i++) {
    const pp = sampleCount(i, [10, 14, 9, 12, 7, 11, 4, 8, 12, 9, 14, 11, 6, 5], fresh);
    const co = sampleCount(i, [1, 2, 3, 2, 4, 1, 0, 2, 1, 3, 2, 1, 0, 2], fresh);
    count += pp + co;
    usd += pp * 0.05 + co * 410 * 0.0025;
  }
  return { tier, reported: true, count, usd: testnet ? 0 : Math.round(usd * 100) / 100, byToken: [] };
}

function stats(fresh: boolean, tier: "mainnet" | "testnet", n = 14): Stats {
  const now = Date.now();
  const testnet = tier === "testnet";
  const days: DayTotals[] = [];
  const feeDays: { day: string; count: number; usd: number }[] = [];
  // every kept day, so the totals are all time like the real ones; `daily` is the last n
  for (let i = 119; i >= 0; i--) {
    const day = new Date(now - i * DAY).toISOString().slice(0, 10);
    // today's private payments wait for the day to close, as on the real portal
    const pp = i === 0 ? 0 : sampleCount(i, [10, 14, 9, 12, 7, 11, 4, 8, 12, 9, 14, 11, 6, 5], fresh);
    const co = sampleCount(i, [1, 2, 3, 2, 4, 1, 0, 2, 1, 3, 2, 1, 0, 2], fresh);
    const dep = sampleCount(i, [2, 4, 2, 3, 2, 4, 1, 3, 2, 4, 3, 2, 1, 2], fresh);
    const fees = pp + co;
    feeDays.push({ day, count: fees, usd: testnet ? 0 : Math.round((pp * 0.05 + co * 410 * 0.0025) * 100) / 100 });
    const vol = testnet ? 0 : co * 410 + dep * 260;
    days.push({
      day,
      privatePayments: pp,
      cashOuts: co,
      deposits: dep,
      swaps: 0,
      volumeUsd: vol,
      swapVolumeUsd: 0,
      commissionUsd: testnet ? 0 : pp * 0.05 + co * 410 * 0.0025,
      vaultFeeUsd: testnet ? 0 : co * 410 * 0.005,
      bySource: { api: sourceTotals({ private_payment: pp, cash_out: co, deposit: dep }, vol), link: sourceTotals(), chain: sourceTotals() },
      rows: [],
    });
  }
  const sum = (f: (d: DayTotals) => number) => days.reduce((a, d) => a + f(d), 0);
  const pp = sum((d) => d.privatePayments);
  const co = sum((d) => d.cashOuts);
  const dep = sum((d) => d.deposits);
  const vol = sum((d) => d.volumeUsd);
  const fees = sum((d) => d.commissionUsd);
  const kind = (count: number, volumeUsd: number, commissionUsd: number) => ({ count, volumeUsd, commissionUsd, unpriced: testnet ? count : 0, vaultFeeUsd: 0, vaultFeeUnpriced: 0 });
  const recent: Stats["recent"] = fresh
    ? []
    : [
        { kind: "cash_out", amount: "412500000", decimals: 6, symbol: "USDG", feeToken: "1031250", feeUsd: 1.03, ago: 9 * 60_000, net: "robinhood" },
        { kind: "deposit", amount: "250000000", decimals: 6, symbol: "USDG", feeToken: "0", feeUsd: 0, ago: 41 * 60_000, net: "robinhood" },
        { kind: "cash_out", amount: "1200000000", decimals: 6, symbol: "USDC", feeToken: "3000000", feeUsd: 3, ago: 3 * HOUR, net: "base" },
        { kind: "deposit", amount: "80000000", decimals: 6, symbol: "USDG", feeToken: "0", feeUsd: 0, ago: 7 * HOUR, net: "tempo" },
      ].map((r, i) => ({
        v: 2,
        id: `act_demo_${i}`,
        kind: r.kind as ActivityKind,
        network: (testnet ? "robinhood-testnet" : r.net) as Stats["recent"][number]["network"],
        chainId: 4663,
        txHash: `0x${String(i + 1).repeat(64)}` as `0x${string}`,
        ts: now - r.ago,
        source: "api",
        keyId: "key_1",
        asset: "0x0000000000000000000000000000000000000001",
        symbol: r.symbol,
        decimals: r.decimals,
        amount: r.amount,
        volumeUsd: testnet ? null : Number(r.amount) / 1e6,
        feeUsd: testnet ? null : r.feeUsd,
        feeToken: r.feeToken,
        feeBasis: r.kind === "cash_out" ? "0.25% of each cash out" : "0% of each deposit",
      }));
  return {
    tier,
    totals: {
      privatePayments: pp,
      cashOuts: co,
      deposits: dep,
      privateSwaps: 0,
      publicVolumeUsd: vol,
      swapVolumeUsd: 0,
      commissionUsd: fees,
      unpriced: testnet ? co + dep : 0,
      vaultFeeUsd: vol * 0.003,
      vaultFeeUnpriced: 0,
    },
    byKind: {
      private_payment: kind(pp, 0, pp * 0.05),
      cash_out: kind(co, vol * 0.6, fees - pp * 0.05),
      deposit: kind(dep, vol * 0.4, 0),
      private_swap: kind(0, 0, 0),
    },
    bySource: { api: sourceTotals({ private_payment: pp, cash_out: co, deposit: dep }, vol), link: sourceTotals(), chain: sourceTotals() },
    byNetwork: fresh
      ? {}
      : {
          robinhood: { private_payment: Math.round(pp * 0.7), cash_out: Math.round(co * 0.6), deposit: Math.round(dep * 0.6), private_swap: 0 },
          base: { private_payment: pp - Math.round(pp * 0.7), cash_out: co - Math.round(co * 0.6), deposit: dep - Math.round(dep * 0.6), private_swap: 0 },
        },
    byNetworkValue: fresh || testnet ? {} : { robinhood: { volumeUsd: vol * 0.6, unpriced: 0 }, base: { volumeUsd: vol * 0.4, unpriced: 0 } },
    byAsset: fresh || testnet
      ? []
      : [
          { network: "robinhood", chainId: 4663, asset: "0x0000000000000000000000000000000000000001", symbol: "USDG", volume: "9840.5", commission: "14.92", swapVolume: "0", vaultFee: "29.52", byKind: { cash_out: "5904.3", deposit: "3936.2", private_swap: "0" } },
          { network: "base", chainId: 8453, asset: "0x0000000000000000000000000000000000000002", symbol: "USDC", volume: "4120", commission: "6.15", swapVolume: "0", vaultFee: "12.3", byKind: { cash_out: "2460", deposit: "1660", private_swap: "0" } },
        ],
    daily: days.slice(-n),
    lastActivity: fresh ? null : now - 9 * 60_000,
    recent,
    days: n,
    charged: false,
    feesCharged: allTimeFees(fresh, testnet, tier),
    feesDaily: { daily: feeDays.slice(-n), complete: true },
  } as Stats;
}

/** The portal's answer to `path`, as the real endpoints would give it. */
export async function demoPortal<T>(path: string, init: { method?: string; body?: unknown }): Promise<T> {
  const fresh = demoMode() === "new";
  const method = init.method ?? "GET";
  await new Promise((r) => setTimeout(r, 250));
  const p = path.split("?")[0];
  if (p === "/session") return { wallet: WALLET, partner: account(fresh) } as T;
  if (p === "/stats") {
    const q = new URLSearchParams(path.split("?")[1] ?? "");
    const n = Number(q.get("days"));
    return stats(fresh, q.get("tier") === "testnet" ? "testnet" : "mainnet", Number.isInteger(n) && n >= 1 && n <= 120 ? n : 14) as T;
  }
  if (p === "/keys" && method === "GET") return { keys: keys(fresh), maxActive: 10, liveKeys: true } as T;
  if (p === "/keys" && method === "POST") {
    const body = (init.body ?? {}) as { name?: string; env?: "live" | "test" };
    const env = body.env === "live" ? "live" : "test";
    return {
      secret: `gloam_${env}_demo0000000000000000000000000000`,
      key: { id: "key_new", name: body.name || "Server", env, display: `gloam_${env}_demo…0000`, createdAt: Date.now(), rotatedAt: null, revokedAt: null, lastUsedAt: null },
    } as T;
  }
  if (p === "/link-codes" && method === "GET") return { codes: codes(fresh), maxLive: 20 } as T;
  if (p === "/account") return { partner: { ...account(fresh), ...((init.body ?? {}) as Partial<PartnerAccount>), logo: null } } as T;
  if (p === "/logo") return { partner: account(fresh), found: false } as T;
  return {} as T;
}
