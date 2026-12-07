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

function account(): PartnerAccount {
  const now = Date.now();
  return {
    id: "ptn_demo",
    owner: WALLET,
    name: "Acme Pay",
    website: "https://acmepay.example",
    payout: { robinhood: WALLET },
    fees: { privatePaymentCents: 5, cashoutBps: 25, depositBps: 0 },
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

function stats(fresh: boolean, tier: "mainnet" | "testnet"): Stats {
  const now = Date.now();
  const testnet = tier === "testnet";
  const days: DayTotals[] = [];
  for (let i = 13; i >= 0; i--) {
    const day = new Date(now - i * DAY).toISOString().slice(0, 10);
    const pp = fresh ? 0 : [3, 5, 2, 8, 6, 9, 4, 11, 7, 12, 9, 14, 10, 0][13 - i]!;
    const co = fresh ? 0 : [1, 0, 2, 1, 3, 1, 0, 2, 4, 1, 2, 3, 2, 1][13 - i]!;
    const dep = fresh ? 0 : [2, 1, 1, 3, 2, 2, 1, 3, 2, 4, 3, 2, 4, 2][13 - i]!;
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
    byNetwork: {},
    byAsset: fresh || testnet
      ? []
      : [
          { network: "robinhood", chainId: 4663, asset: "0x0000000000000000000000000000000000000001", symbol: "USDG", volume: "9840.5", commission: "14.92", swapVolume: "0", vaultFee: "29.52", byKind: { cash_out: "5904.3", deposit: "3936.2", private_swap: "0" } },
          { network: "base", chainId: 8453, asset: "0x0000000000000000000000000000000000000002", symbol: "USDC", volume: "4120", commission: "6.15", swapVolume: "0", vaultFee: "12.3", byKind: { cash_out: "2460", deposit: "1660", private_swap: "0" } },
        ],
    daily: days,
    lastActivity: fresh ? null : now - 9 * 60_000,
    recent,
    days: 14,
    charged: false,
  } as Stats;
}

/** The portal's answer to `path`, as the real endpoints would give it. */
export async function demoPortal<T>(path: string, init: { method?: string; body?: unknown }): Promise<T> {
  const fresh = demoMode() === "new";
  const method = init.method ?? "GET";
  await new Promise((r) => setTimeout(r, 250));
  const p = path.split("?")[0];
  if (p === "/session") return { wallet: WALLET, partner: account() } as T;
  if (p === "/stats") return stats(fresh, new URLSearchParams(path.split("?")[1] ?? "").get("tier") === "testnet" ? "testnet" : "mainnet") as T;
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
  if (p === "/account") return { partner: account() } as T;
  return {} as T;
}
