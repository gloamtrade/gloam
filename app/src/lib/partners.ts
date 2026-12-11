/**
 * The Gloam partner program: partner accounts, fee settings, and the
 * accounting of what each partner brought in, by where it was seen:
 *   api    relayed or reported with the partner's API key
 *   link   opened from the partner's link (a link code, lib/partnerLinks) and
 *          checked on chain once it landed (lib/partnerAttribution)
 *   chain  a past cash out found on chain paying one of the partner's own
 *          receiving addresses (lib/partnerBackfill)
 * Server only.
 *
 * How fees work (lib/partnerFeeMath, lib/partnerFees):
 *  - A private payment hides its amount from everyone, the relay included. So
 *    a partner's fee on one is a flat amount per payment.
 *  - Deposits and cash outs cross between a public wallet and the vault, so
 *    their amount is public, and a fee can be a share of it (basis points).
 *  - It is an interface fee: the user pays it on top, as one extra private
 *    payment to the partner's Gloam address (feeTo), added by the client (the
 *    Gloam app for a partner's link, the partner's own app for its API key). The
 *    vault does not enforce it. A fee counts as charged once its transfer lands,
 *    with the amount the client reported (lib/partnerFees). The fee each record
 *    below carries (feeUsd, feeToken) is what the setting puts on that payment,
 *    not proof that it was paid.
 *
 * What is recorded per transaction: network, kind, tx hash, time, where it was
 * seen (source), and for public edges only the asset and amount (both already
 * on chain: a deposit's, a cash out's, a private swap's input) and the vault's
 * own cash-out fee on it. Never a note, a secret, a wallet, an IP, a recipient
 * of a private send, or a private amount. A private swap carries no partner fee.
 *
 * Mainnet and testnet are kept apart everywhere (every counter names its
 * network, and every view is for one tier), and testnet activity is counted but
 * never valued in dollars.
 *
 * Storage (lib/partnersKv), all under gloam:partners:v1:
 *   partner:<id>            partner record (JSON)
 *   relay-approved:<id>     "1" when an admin approved the relay's larger budget
 *   name-ok:<id>            the account name an admin approved to show in links
 *   hidden:<id>             "1" when an admin hid the account from the admin list (a test account, say)
 *   logo:<id>, logo-meta:<id>  the account's logo and what it is (lib/partnerLogo)
 *   owner:<address>         partner id for a wallet (one account per wallet)
 *   partners                set of partner ids
 *   removed:<id>            an admin removed this account (JSON; lib/partnerRemove): it reads as
 *                           no account from then on, and its past activity stays under its id
 *   removed-owner:<address> the wallet's last removed account, for the notice in the portal (JSON)
 *                           (an admin can also delete an account for good, lib/partnerDelete: every
 *                           key here and in the partner modules that names it goes)
 *   tx:<chainId>:<hash>     partner id that a transaction is attributed to
 *   txrec:<chainId>:<hash>  that partner and the record, so a claim can be moved (JSON)
 *   events:<id>             newest-first list of activity records (capped)
 *   stats2:<id>             running counters (fields below)
 *   day2:<id>:<YYYY-MM-DD>  per-day counters, kept 120 days
 *   v2:<id>                 set once the account's older counters were replayed into stats2
 *
 * Counter fields: <network>|<source>|<kind>|<metric>, metric n (count), usd
 * (volume, USD micros), fee (the setting's fee, USD micros), vf (the vault's
 * fee, USD micros), unp (public edges with no price), vfu (vault fees with no
 * price); a|<chainId>|<asset>|<kind>|vt|ft|vft per asset (volume, partner fee and
 * vault fee, micro-units, all-time only); last|<tier>.
 */
import { isIP } from "node:net";
import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import { loadEthUsd, loadSolUsd, loadZecUsd } from "./live-quotes";
import { getNetwork, isNetworkKey, type GloamNetwork, type NetworkKey } from "./networks";
import { cleanText, looksLikeGloam } from "./paymentNote";
import { readSwapRef } from "./swapLink";
import { hashNumbers, jsonOf, k, kv, kv1, type KvCommand } from "./partnersKv";
import { randomId } from "./apiKeys";
import { isDollarStable, shieldTokensFor, supportsNativeShield } from "./tokens";
import { isValidReceiveTag } from "./receiveTag";
import type { FeeAddresses } from "./partnerFeeMath";
import { logoUrl, readLogoMeta, type LogoMeta } from "./partnerLogoMeta";
import { ringsAssets, RINGS_SOL_MINT } from "./solanaRings/config";
import {
  isPartnerFeeKey,
  isPartnerNetworkKey,
  isSolanaPartnerKey,
  partnerFeeKeyLabel,
  partnerNet,
  partnerNetForChain,
  PARTNER_NETWORK_KEYS,
  type PartnerNetworkKey,
  type SolanaPartnerKey,
} from "./partnerNetworks";

export * from "./partnerNetworks";

// ---------------------------------------------------------------- fees

export type PartnerFees = {
  /** Flat fee per private payment, in US cents. */
  privatePaymentCents: number;
  /** Share of each cash out, in basis points (1 bp = 0.01%). */
  cashoutBps: number;
  /** Share of each deposit, in basis points. */
  depositBps: number;
};

export const FEE_LIMITS: Record<keyof PartnerFees, { min: number; max: number }> = {
  privatePaymentCents: { min: 0, max: 100 },
  cashoutBps: { min: 0, max: 100 },
  depositBps: { min: 0, max: 100 },
};

export const DEFAULT_FEES: PartnerFees = { privatePaymentCents: 0, cashoutBps: 0, depositBps: 0 };

export class PartnerError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = "bad_request"
  ) {
    super(message);
  }
}

/** Whole numbers inside FEE_LIMITS, or a plain-language reason. */
export function validateFees(input: unknown, base: PartnerFees = DEFAULT_FEES): PartnerFees {
  if (input == null) return { ...base };
  if (typeof input !== "object") throw new PartnerError("Fees must be an object.", 400, "bad_fees");
  const raw = input as Record<string, unknown>;
  const out: PartnerFees = { ...base };
  for (const field of Object.keys(FEE_LIMITS) as (keyof PartnerFees)[]) {
    if (raw[field] === undefined) continue;
    const v = typeof raw[field] === "string" && raw[field] !== "" ? Number(raw[field]) : raw[field];
    const { min, max } = FEE_LIMITS[field];
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
      const what =
        field === "privatePaymentCents"
          ? `The fee per private payment must be a whole number of cents from ${min} to ${max}.`
          : `The ${field === "cashoutBps" ? "cash out" : "deposit"} fee must be a whole number of basis points from ${min} to ${max} (${max / 100}%).`;
      throw new PartnerError(what, 400, "bad_fees");
    }
    out[field] = v;
  }
  return out;
}

export type EdgeAmount = {
  /** Smallest units, as on chain. */
  amount: bigint;
  decimals: number;
  /** USD per whole token, in micro-dollars; null when there is no price. */
  priceMicros: bigint | null;
};

export type Commission = {
  /** The setting's fee in micro-dollars, null when a public edge has no price. */
  feeUsdMicros: bigint | null;
  /** The setting's fee in the transaction's own token (smallest units); public edges only. */
  feeToken: bigint | null;
  /** USD value of a public edge in micro-dollars; null for private payments or no price. */
  volumeUsdMicros: bigint | null;
};

/**
 * What a partner key brought in. A private swap is counted with its input (the
 * asset and amount the swap's unshield names, public on chain) and carries no
 * partner fee: there is no fee setting for swaps.
 */
export type ActivityKind = "private_payment" | "cash_out" | "deposit" | "private_swap";
export const ACTIVITY_KINDS: ActivityKind[] = ["private_payment", "cash_out", "deposit", "private_swap"];

/** The fee a partner's setting puts on one transaction. Pure; rounds down. */
export function commissionFor(kind: ActivityKind, fees: PartnerFees, edge?: EdgeAmount | null): Commission {
  if (kind === "private_payment") {
    return { feeUsdMicros: BigInt(fees.privatePaymentCents) * 10_000n, feeToken: null, volumeUsdMicros: null };
  }
  if (kind === "private_swap") {
    // No partner fee on a swap: only its input's dollar value, when it has a price.
    const volumeUsdMicros =
      edge && edge.amount >= 0n && edge.priceMicros != null ? (edge.amount * edge.priceMicros) / 10n ** BigInt(edge.decimals) : null;
    return { feeUsdMicros: 0n, feeToken: 0n, volumeUsdMicros };
  }
  if (!edge || edge.amount < 0n) return { feeUsdMicros: null, feeToken: null, volumeUsdMicros: null };
  const bps = BigInt(kind === "cash_out" ? fees.cashoutBps : fees.depositBps);
  const feeToken = (edge.amount * bps) / 10_000n;
  if (edge.priceMicros == null) return { feeUsdMicros: null, feeToken, volumeUsdMicros: null };
  const volumeUsdMicros = (edge.amount * edge.priceMicros) / 10n ** BigInt(edge.decimals);
  return { feeUsdMicros: (volumeUsdMicros * bps) / 10_000n, feeToken, volumeUsdMicros };
}

/** Smallest units to micro-units (six decimals), so token sums fit a 64-bit counter. */
export function toMicroUnits(raw: bigint, decimals: number): bigint {
  return decimals >= 6 ? raw / 10n ** BigInt(decimals - 6) : raw * 10n ** BigInt(6 - decimals);
}

/** "$0.05 per private payment", "0.25% of each cash out". */
export function describeFee(kind: ActivityKind, fees: PartnerFees): string {
  if (kind === "private_swap") return "No partner fee on private swaps";
  if (kind === "private_payment") return `$${(fees.privatePaymentCents / 100).toFixed(2)} per private payment`;
  const bps = kind === "cash_out" ? fees.cashoutBps : fees.depositBps;
  return `${(bps / 100).toFixed(2)}% of each ${kind === "cash_out" ? "cash out" : "deposit"}`;
}

// ---------------------------------------------------------------- assets + prices

export type AssetInfo = { symbol: string; decimals: number; stable: boolean };

/** A listed Solana asset by its mint (SOL as RINGS_SOL_MINT). */
function solanaAssetInfo(key: SolanaPartnerKey, mint: string): AssetInfo | null {
  const a = ringsAssets(key === "solana-devnet" ? "devnet" : "mainnet").find((x) => (x.mint ?? RINGS_SOL_MINT) === mint);
  return a ? { symbol: a.symbol, decimals: a.decimals, stable: a.stable === true } : null;
}

/** A public-edge asset on any partner network: an EVM token address, or a Solana mint. */
export function partnerAssetInfo(key: PartnerNetworkKey, asset: string): AssetInfo | null {
  if (isSolanaPartnerKey(key)) return solanaAssetInfo(key, asset);
  if (!isAddress(asset)) return null;
  return assetInfo(getNetwork(key), asset as Address);
}

/** How an asset is written in keys: EVM addresses lowercased, Solana mints as they are (base58 is case-sensitive). */
function assetTag(network: PartnerNetworkKey, asset: string): string {
  return isSolanaPartnerKey(network) ? asset : asset.toLowerCase();
}

/** A public-edge asset Gloam knows on a network: listed tokens, plus the native coin where it shields. */
export function assetInfo(net: GloamNetwork, asset: Address): AssetInfo | null {
  const a = asset.toLowerCase();
  if (a === zeroAddress) {
    return supportsNativeShield(net.chainId)
      ? { symbol: net.primaryAsset.symbol, decimals: net.primaryAsset.decimals, stable: false }
      : null;
  }
  const t = shieldTokensFor(net.chainId).find((x) => x.address.toLowerCase() === a);
  return t ? { symbol: t.symbol, decimals: t.decimals, stable: isDollarStable(t) } : null;
}

const coinPrices = new Map<string, { at: number; micros: bigint | null }>();
const COIN_FEEDS: Record<string, () => Promise<number | null>> = { ETH: loadEthUsd, SOL: loadSolUsd, ZEC: loadZecUsd };

/**
 * USD per whole token in micro-dollars, at the time of the transaction.
 * Stablecoins count as $1; ETH, SOL and ZEC from the price feeds the app
 * already uses (cached five minutes); stock tokens and unknown tokens are left
 * unpriced.
 */
export async function priceMicrosFor(info: AssetInfo | null): Promise<bigint | null> {
  if (!info) return null;
  if (info.stable) return 1_000_000n;
  const feed = COIN_FEEDS[info.symbol];
  if (!feed) return null;
  const hit = coinPrices.get(info.symbol);
  if (hit && Date.now() - hit.at <= 5 * 60_000) return hit.micros;
  const usd = await feed().catch(() => null);
  const micros = usd && usd > 0 ? BigInt(Math.round(usd * 1e6)) : null;
  coinPrices.set(info.symbol, { at: Date.now(), micros });
  return micros;
}

// ---------------------------------------------------------------- partners

export type PayoutAddresses = Partial<Record<NetworkKey, Address>>;

export type Partner = {
  id: string;
  /** The wallet that signs in, lowercase. */
  owner: Address;
  name: string;
  website: string | null;
  /** The partner's X handle, without the @ (cleanXHandle); null or missing when none was given. */
  x?: string | null;
  /** Public payout addresses per network (kept; fees arrive privately at feeTo). */
  payout: PayoutAddresses;
  fees: PartnerFees;
  /**
   * The partner's Gloam address (gloamr2.… or gloamr1.…) where its fees arrive, by chain
   * ("robinhood", "elysium", "bnb") or network key (lib/partnerNetworks
   * isPartnerFeeKey). No address on a network: no fee is added there.
   */
  feeTo?: FeeAddresses;
  /**
   * Set by a Gloam admin, never by the partner, and kept under its own key apart
   * from the record, so a save of the record never changes it. Payment messages from
   * an approved account's keys use the relay's larger message budget; every other
   * account's keys share one the size of the budget for messages sent without a key.
   */
  relayApproved?: boolean;
  /**
   * The name an admin approved to show in links ("From Motion · Gloam partner"),
   * kept under its own key like relayApproved. Locked: a later rename shows only
   * once an admin approves it again. null: nothing is shown.
   */
  approvedName?: string | null;
  /** The account's logo (lib/partnerLogo), kept under its own keys like the approvals; null: its initials show. */
  logo?: LogoMeta | null;
  /**
   * Set by a Gloam admin, kept under its own key: left out of the admin list's
   * default view and of the program's totals (test accounts). The account keeps
   * working; nothing about it changes for the partner.
   */
  hidden?: boolean;
  createdAt: number;
  updatedAt: number;
};

export const PARTNER_NAME_MAX = 60;

/**
 * Why a name can't be an account's name, or null. The rules a swap link's ref
 * is held to (lib/swapLink readSwapRef): a plain name of at most 32 characters
 * and 4 words, no web address, no markup, and never "Gloam"; and plain ASCII
 * only, so no look-alike letters.
 */
export function partnerNameProblem(name: string): string | null {
  if (name.length < 2) return "Add your app's name (at least two characters).";
  if (looksLikeGloam(name)) return "A partner name can't include Gloam.";
  // plain ASCII only, so a look-alike letter (a Cyrillic "о" in "Glоam") can't pass
  if (/[^\x20-\x7e]/.test(name)) return "Use plain letters and digits (A to Z, 0 to 9) and spaces.";
  const { ref, problem } = readSwapRef(name);
  if (!ref || ref !== name) {
    return problem && /Gloam/.test(problem)
      ? "A partner name can't include Gloam."
      : "Use a plain name: letters and digits, up to 32 characters and 4 words, no web address.";
  }
  return null;
}

export function cleanPartnerName(raw: unknown): string {
  return cleanText(typeof raw === "string" ? raw : "", PARTNER_NAME_MAX);
}

/** An http(s) URL, normalized, or null for empty. Throws on anything else. */
export function cleanWebsite(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw !== "string") throw new PartnerError("The website must be a link.", 400, "bad_website");
  const s = raw.trim();
  if (!s) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    throw new PartnerError("That website does not look like a link.", 400, "bad_website");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new PartnerError("The website must start with https://.", 400, "bad_website");
  }
  if (url.username || url.password || !url.hostname.includes(".")) {
    throw new PartnerError("That website does not look like a link.", 400, "bad_website");
  }
  // a public site by its name: never an IP address or a local name
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host) || /(^|\.)(localhost|local|internal|home\.arpa)$/.test(host) || !/\.[a-z][a-z0-9-]*$/.test(host)) {
    throw new PartnerError("Use your site's public address, like https://yourapp.com.", 400, "bad_website");
  }
  const out = url.toString().replace(/\/$/, "");
  if (out.length > 200) throw new PartnerError("That link is too long.", 400, "bad_website");
  return out;
}

/** An X handle: what X allows, 1 to 15 letters, digits or underscores. */
const X_HANDLE = /^[A-Za-z0-9_]{1,15}$/;
/** x.com paths that are not profiles. */
const X_NOT_PROFILES = new Set([
  "home", "explore", "search", "notifications", "messages", "settings", "i", "intent", "share", "login", "logout",
  "signup", "tos", "privacy", "compose", "hashtag", "account", "jobs", "about", "download",
]);

/**
 * An X profile as its handle, without the @: from "@yourapp", "yourapp" or a
 * profile link on x.com or twitter.com (with or without https://, www. or
 * mobile.). null for empty. Throws a PartnerError for anything else, and for
 * Gloam's own handles: a partner's profile is its own.
 */
export function cleanXHandle(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw !== "string") throw new PartnerError("Your X profile must be a handle or a link.", 400, "bad_x");
  let s = raw.trim();
  if (!s) return null;
  if (s.length > 200) throw new PartnerError("That X profile is too long.", 400, "bad_x");
  if (/^(https?:\/\/)?(www\.|mobile\.)?(x|twitter)\.com(\/|$)/i.test(s)) {
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    } catch {
      throw new PartnerError("That X link does not look right. Use your profile link, like x.com/yourapp.", 400, "bad_x");
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 1 || url.username || url.password) {
      throw new PartnerError("Use your profile link, like x.com/yourapp, or your handle.", 400, "bad_x");
    }
    s = decodeURIComponent(parts[0]!);
  }
  s = s.replace(/^@/, "");
  if (!X_HANDLE.test(s) || X_NOT_PROFILES.has(s.toLowerCase())) {
    throw new PartnerError("That is not an X handle. Use letters, digits and _, up to 15, like @yourapp.", 400, "bad_x");
  }
  if (looksLikeGloam(s)) throw new PartnerError("Your X profile can't be Gloam's. Use your app's own.", 400, "bad_x");
  return s;
}

/** Checksummed payout addresses per known network. Empty strings clear one. */
export function validatePayout(input: unknown, base: PayoutAddresses = {}): PayoutAddresses {
  if (input == null) return { ...base };
  if (typeof input !== "object") throw new PartnerError("Payout addresses must be an object.", 400, "bad_payout");
  const out: PayoutAddresses = { ...base };
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!isNetworkKey(key)) throw new PartnerError(`Unknown network "${key.slice(0, 24)}".`, 400, "bad_payout");
    if (value === null || value === "") {
      delete out[key];
      continue;
    }
    if (typeof value !== "string" || !isAddress(value.trim(), { strict: false }) || value.trim().toLowerCase() === zeroAddress) {
      throw new PartnerError(`The ${getNetwork(key).label} payout address is not a valid wallet address.`, 400, "bad_payout");
    }
    out[key] = getAddress(value.trim());
  }
  return out;
}

/** Gloam addresses (gloamr2.… or gloamr1.…) where fees arrive, per chain or network. Empty strings clear one. */
export function validateFeeTo(input: unknown, base: FeeAddresses = {}): FeeAddresses {
  if (input == null) return { ...base };
  if (typeof input !== "object") throw new PartnerError("Fee addresses must be an object.", 400, "bad_fee_to");
  const out: FeeAddresses = { ...base };
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!isPartnerFeeKey(key)) throw new PartnerError(`Unknown network "${key.slice(0, 24)}".`, 400, "bad_fee_to");
    if (value === null || value === "") {
      delete out[key];
      continue;
    }
    if (typeof value !== "string" || !isValidReceiveTag(value)) {
      throw new PartnerError(
        `The ${partnerFeeKeyLabel(key)} fee address must be a Gloam address (gloamr2.… or gloamr1.…). Copy it from Receive in the Gloam app.`,
        400,
        "bad_fee_to"
      );
    }
    out[key] = value.trim();
  }
  return out;
}

/** A stored record with what lives under its own keys: the approvals, the logo, the admin's hide. */
function withApproval(raw: unknown, approved: unknown, nameOk: unknown = null, logoMeta: unknown = null, hidden: unknown = null): Partner | null {
  const p = jsonOf<Partner>(raw);
  return p
    ? {
        ...p,
        x: typeof p.x === "string" && p.x ? p.x : null,
        relayApproved: approved === "1",
        approvedName: typeof nameOk === "string" && nameOk ? nameOk : null,
        logo: readLogoMeta(logoMeta),
        hidden: hidden === "1",
      }
    : null;
}

/** The record as stored: everything but what lives under its own keys. */
function recordOf(p: Partner): string {
  const { relayApproved: _approval, approvedName: _name, logo: _logo, hidden: _hidden, ...rest } = p;
  return JSON.stringify(rest);
}

export function isPartnerId(id: unknown): id is string {
  return typeof id === "string" && /^ptr_[A-Za-z0-9]{6,32}$/.test(id);
}

/** Null for an unknown id, and for an account an admin removed, whatever is left under its keys. */
export async function getPartner(id: string): Promise<Partner | null> {
  if (!isPartnerId(id)) return null;
  const [raw, approved, nameOk, removed, logoMeta, hidden] = await kv([
    ["GET", k("partner", id)],
    ["GET", k("relay-approved", id)],
    ["GET", k("name-ok", id)],
    ["EXISTS", k("removed", id)],
    ["GET", k("logo-meta", id)],
    ["GET", k("hidden", id)],
  ]);
  if (Number(removed) > 0) return null;
  return withApproval(raw, approved, nameOk, logoMeta, hidden);
}

/** What the portal tells a wallet whose account an admin removed. */
export type RemovedNotice = { name: string; removedAt: number };

/** The wallet's last removed account, when it has no account now; null otherwise. */
export async function removedNoticeFor(owner: string): Promise<RemovedNotice | null> {
  const r = jsonOf<{ name?: unknown; removedAt?: unknown }>(await kv1(["GET", k("removed-owner", owner.toLowerCase())]));
  return r && typeof r.name === "string" && typeof r.removedAt === "number" ? { name: r.name, removedAt: r.removedAt } : null;
}

export async function getPartnerByOwner(owner: string): Promise<Partner | null> {
  const id = await kv1(["GET", k("owner", owner.toLowerCase())]);
  return typeof id === "string" ? getPartner(id) : null;
}

export type PartnerInput = {
  name?: unknown;
  website?: unknown;
  /** An X handle or profile link (cleanXHandle). */
  x?: unknown;
  payout?: unknown;
  fees?: unknown;
  feeTo?: unknown;
};

/** Throws a PartnerError for what a new account would refuse, making nothing. */
export function checkNewPartner(input: PartnerInput): void {
  const problem = partnerNameProblem(cleanPartnerName(input.name));
  if (problem) throw new PartnerError(problem, 400, "bad_name");
  cleanWebsite(input.website);
  cleanXHandle(input.x);
  validatePayout(input.payout, {});
  validateFees(input.fees, DEFAULT_FEES);
  validateFeeTo(input.feeTo, {});
}

/** Creates the wallet's partner account, or updates it. Never changes its approval (setRelayApproved). */
export async function upsertPartner(owner: Address, input: PartnerInput): Promise<Partner> {
  const existing = await getPartnerByOwner(owner);
  const now = Date.now();
  const name = input.name === undefined && existing ? existing.name : cleanPartnerName(input.name);
  // a new name follows the plain-name rules; an account's earlier name stays as it was
  if (!existing || name !== existing.name) {
    const problem = partnerNameProblem(name);
    if (problem) throw new PartnerError(problem, 400, "bad_name");
  }
  const website = input.website === undefined && existing ? existing.website : cleanWebsite(input.website);
  const x = input.x === undefined && existing ? (existing.x ?? null) : cleanXHandle(input.x);
  const payout = validatePayout(input.payout, existing?.payout ?? {});
  const fees = validateFees(input.fees, existing?.fees ?? DEFAULT_FEES);
  const feeTo = validateFeeTo(input.feeTo, existing?.feeTo ?? {});

  if (existing) {
    const next: Partner = { ...existing, name, website, x, payout, fees, feeTo, updatedAt: now };
    await kv1(["SET", k("partner", existing.id), recordOf(next)]);
    return next;
  }
  const partner: Partner = {
    id: randomId("ptr"),
    owner: owner.toLowerCase() as Address,
    name,
    website,
    x,
    payout,
    fees,
    feeTo,
    createdAt: now,
    updatedAt: now,
  };
  // The account first, then the wallet's claim on it: a claim with no account behind it locks the wallet out.
  await kv1(["SET", k("partner", partner.id), recordOf(partner)]);
  const [claimed] = await kv([["SET", k("owner", partner.owner), partner.id, "NX"]]);
  if (claimed !== "OK") {
    // Two tabs signed up at once: keep the first account.
    const first = await getPartnerByOwner(owner);
    if (first) {
      await kv1(["DEL", k("partner", partner.id)]).catch(() => undefined);
      return first;
    }
    // A claim with nothing behind it, from a signup that stopped halfway: this one takes its place.
    await kv1(["SET", k("owner", partner.owner), partner.id]);
  }
  await kv1(["SADD", k("partners"), partner.id]);
  return partner;
}

/**
 * Admin only: approves this account for the relay's larger message budget, or takes
 * that back. Written under its own key, never with the record. Null when there is no
 * such account.
 */
export async function setRelayApproved(id: string, approved: boolean): Promise<Partner | null> {
  if (!(await getPartner(id))) return null;
  await kv1(approved ? ["SET", k("relay-approved", id), "1"] : ["DEL", k("relay-approved", id)]);
  return getPartner(id);
}

/**
 * Admin only: approves the account's current name to show in links, or takes
 * that back. The name must follow the plain-name rules. Null when there is no
 * such account.
 */
export async function setApprovedName(id: string, approve: boolean, expectedName?: string): Promise<Partner | null> {
  const p = await getPartner(id);
  if (!p) return null;
  if (approve) {
    // the name the admin read: a rename between loading the list and approving is not approved with it
    if (expectedName !== undefined && expectedName !== p.name) {
      throw new PartnerError("This partner's name changed since the list loaded. Check the new name, then approve it.", 409, "name_changed");
    }
    const problem = partnerNameProblem(p.name);
    if (problem) throw new PartnerError(`This name can't be shown in links: ${problem}`, 400, "bad_name");
    await kv1(["SET", k("name-ok", id), p.name]);
  } else {
    await kv1(["DEL", k("name-ok", id)]);
  }
  return getPartner(id);
}

/**
 * Admin only: hides the account from the admin list's default view and the
 * program's totals, or shows it again. Written under its own key; the account
 * itself, its keys and links keep working. Null when there is no such account.
 */
export async function setHidden(id: string, hidden: boolean): Promise<Partner | null> {
  if (!(await getPartner(id))) return null;
  await kv1(hidden ? ["SET", k("hidden", id), "1"] : ["DEL", k("hidden", id)]);
  return getPartner(id);
}

export async function listPartners(): Promise<Partner[]> {
  const ids = (await kv1(["SMEMBERS", k("partners")])) as string[];
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const per = 5;
  const raw = await kv(
    ids.flatMap(
      (id) =>
        [
          ["GET", k("partner", id)],
          ["GET", k("relay-approved", id)],
          ["GET", k("name-ok", id)],
          ["GET", k("logo-meta", id)],
          ["GET", k("hidden", id)],
        ] as KvCommand[]
    )
  );
  return ids
    .map((_, i) => withApproval(raw[per * i], raw[per * i + 1], raw[per * i + 2], raw[per * i + 3], raw[per * i + 4]))
    .filter((p): p is Partner => Boolean(p))
    .sort((a, b) => b.createdAt - a.createdAt);
}

// ---------------------------------------------------------------- accounting

/** Where a partner's activity was seen (see the top of this file). */
export type ActivitySource = "api" | "link" | "chain";
export const ACTIVITY_SOURCES: ActivitySource[] = ["api", "link", "chain"];
export const SOURCE_LABEL: Record<ActivitySource, string> = {
  api: "Via API key",
  link: "Via link",
  chain: "Matched on chain",
};

/** Mainnet and testnet are never added together. */
export type Tier = "mainnet" | "testnet";
export const TIERS: Tier[] = ["mainnet", "testnet"];

export function tierOf(network: PartnerNetworkKey): Tier {
  return partnerNet(network).testnet ? "testnet" : "mainnet";
}

export function isTier(raw: unknown): raw is Tier {
  return raw === "mainnet" || raw === "testnet";
}

export type ActivityRecord = {
  /** 2 for records counted into stats2; older ones were replayed into it once (ensureMigrated). */
  v?: 2;
  id: string;
  kind: ActivityKind;
  network: PartnerNetworkKey;
  chainId: number;
  /** An EVM transaction hash, or a Solana signature (base58). */
  txHash: string;
  /** ms since epoch: when Gloam recorded it, or the block's time for a link or an on-chain match. */
  ts: number;
  /** Where it was seen. Records from before sources existed have none and read as "api". */
  source?: ActivitySource;
  /** The API key that brought it in (source "api"). */
  keyId: string | null;
  /** The partner's link code it came through (source "link"). */
  linkCode?: string | null;
  /**
   * How a link count was bound (source "link"): "relay", the relay bound the code to the
   * transaction it sent (fee-split grade); "wallet", the payer's app registered it before
   * its wallet sent (attribution grade). lib/partnerAttribution.
   */
  linkBind?: "relay" | "wallet" | null;
  /** The vault's own cash-out fee on it, smallest units of `asset`; null when not known. */
  vaultFee?: string | null;
  vaultFeeUsd?: number | null;
  /** Public edges only (deposits, cash outs, a swap's input): what is already on chain. An EVM token address, or a Solana mint. */
  asset: string | null;
  symbol: string | null;
  decimals: number | null;
  /** Smallest units. */
  amount: string | null;
  /** null on testnet, and for a token with no price. */
  volumeUsd: number | null;
  /** The setting's fee in USD (null on testnet, or when a public edge has no price). */
  feeUsd: number | null;
  /** The setting's fee in the transaction's own token, smallest units (public edges). */
  feeToken: string | null;
  /** The setting that produced the fee, e.g. "0.25% of each cash out". */
  feeBasis: string;
};

const EVENTS_MAX = 200;
const DAY_TTL_SEC = 120 * 86_400;
const TX_TTL_SEC = 400 * 86_400;

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const micros = (v: bigint | null): number | null => (v == null ? null : Number(v) / 1e6);
const toMicros = (v: number | null | undefined): bigint | null => (v == null ? null : BigInt(Math.round(v * 1e6)));

/** A stored record as shown: one from before sources existed came in with a key. */
function normalized(r: ActivityRecord): ActivityRecord {
  return { ...r, source: r.source ?? "api", linkCode: r.linkCode ?? null, linkBind: r.linkBind ?? null, vaultFee: r.vaultFee ?? null, vaultFeeUsd: r.vaultFeeUsd ?? null };
}

/**
 * The counter fields one record adds (see the top of this file), all worked out
 * from the record itself, so a claim can be taken back exactly (reverseActivity).
 * Pure.
 */
export function incrementsOf(r: ActivityRecord): [string, bigint][] {
  const base = `${r.network}|${r.source ?? "api"}|${r.kind}|`;
  const out: [string, bigint][] = [[`${base}n`, 1n]];
  // a link count the payer's wallet registered, apart from the relay-bound ones
  if ((r.source ?? "api") === "link" && r.linkBind === "wallet") out.push([`${base}nw`, 1n]);
  const fee = toMicros(r.feeUsd);
  if (fee != null) out.push([`${base}fee`, fee]);
  if (r.kind !== "private_payment") {
    const usd = toMicros(r.volumeUsd);
    out.push(usd != null ? [`${base}usd`, usd] : [`${base}unp`, 1n]);
  }
  const vf = r.vaultFee == null ? null : BigInt(r.vaultFee);
  const vfUsd = toMicros(r.vaultFeeUsd);
  if (vfUsd != null && vfUsd > 0n) out.push([`${base}vf`, vfUsd]);
  else if (vf != null && vf > 0n) out.push([`${base}vfu`, 1n]);
  if (r.kind !== "private_payment" && r.asset && r.decimals != null && r.amount != null) {
    const tag = `a|${r.chainId}|${assetTag(r.network, r.asset)}|${r.kind}|`;
    out.push([`${tag}vt`, toMicroUnits(BigInt(r.amount), r.decimals)]);
    if (r.feeToken != null && r.kind !== "private_swap") out.push([`${tag}ft`, toMicroUnits(BigInt(r.feeToken), r.decimals)]);
    if (vf != null && vf > 0n) out.push([`${tag}vft`, toMicroUnits(vf, r.decimals)]);
  }
  return out;
}

/** The commands that add (or, with sign -1, take back) one record's counters for a partner. */
function counterCommands(partnerId: string, r: ActivityRecord, sign: 1n | -1n): KvCommand[] {
  const incr = incrementsOf(r);
  const dayKey = k("day2", partnerId, utcDay(r.ts));
  const cmds: KvCommand[] = [];
  for (const [f, v] of incr) cmds.push(["HINCRBY", k("stats2", partnerId), f, (v * sign).toString()]);
  for (const [f, v] of incr) if (!f.startsWith("a|")) cmds.push(["HINCRBY", dayKey, f, (v * sign).toString()]);
  cmds.push(["EXPIRE", dayKey, DAY_TTL_SEC]);
  return cmds;
}

/**
 * Attribute one transaction to a partner and count it. A transaction can be
 * attributed once, to one partner (first claim wins); a second claim returns
 * `duplicate`. Prices are read at the time of recording, on mainnet only: a
 * testnet transaction is counted, never valued.
 */
export async function recordActivity(args: {
  partner: Partner;
  keyId: string | null;
  /** A Gloam EVM network, or partnerNet("solana"). */
  network: { key: PartnerNetworkKey; chainId: number; testnet?: boolean };
  kind: ActivityKind;
  /** An EVM transaction hash, or a Solana signature. */
  txHash: string;
  /** Public edges: the asset (EVM token address or Solana mint) and amount the chain shows. */
  edge?: { asset: string; amount: bigint } | null;
  /** Where it was seen; "api" when left out. */
  source?: ActivitySource;
  /** The link code it came through (source "link"). */
  linkCode?: string | null;
  /** How that link count was bound (source "link"). */
  linkBind?: "relay" | "wallet" | null;
  /** The vault's own fee on a public edge, smallest units of its asset; null or left out when not known. */
  vaultFee?: bigint | null;
  /** When it happened, ms (the block's time for a link or an on-chain match): it keeps its own day and never moves `last` back. */
  now?: number;
}): Promise<{ recorded: true; record: ActivityRecord } | { recorded: false; reason: "duplicate" }> {
  const { partner, network: net, kind } = args;
  const source: ActivitySource = args.source ?? "api";
  const now = args.now ?? Date.now();
  // EVM hashes are hex (any case); a Solana signature is base58 and keeps its case
  const solana = isSolanaPartnerKey(net.key);
  const txHash = solana ? args.txHash : args.txHash.toLowerCase();
  const [claim] = await kv([["SET", k("tx", net.chainId, txHash), partner.id, "NX", "EX", TX_TTL_SEC]]);
  if (claim !== "OK") return { recorded: false, reason: "duplicate" };

  const testnet = net.testnet === true;
  let info: AssetInfo | null = null;
  let edgeAmount: EdgeAmount | null = null;
  if (kind !== "private_payment" && args.edge) {
    info = partnerAssetInfo(net.key, args.edge.asset);
    edgeAmount = {
      amount: args.edge.amount,
      decimals: info?.decimals ?? 18,
      // test tokens have no price: a testnet transaction is never worth dollars here
      priceMicros: testnet ? null : await priceMicrosFor(info),
    };
  }
  let c = commissionFor(kind, partner.fees, edgeAmount);
  if (testnet) c = { ...c, feeUsdMicros: null, volumeUsdMicros: null };
  // Deposits and private payments are free in the vault: their fee is 0, known.
  const vaultFee =
    kind === "private_payment" || kind === "deposit" ? 0n : args.vaultFee != null && args.vaultFee >= 0n ? args.vaultFee : null;
  const vaultFeeUsdMicros =
    vaultFee == null
      ? null
      : vaultFee === 0n
        ? 0n
        : edgeAmount?.priceMicros != null
          ? (vaultFee * edgeAmount.priceMicros) / 10n ** BigInt(edgeAmount.decimals)
          : null;

  const record: ActivityRecord = {
    v: 2,
    id: randomId("act"),
    kind,
    network: net.key,
    chainId: net.chainId,
    txHash,
    ts: now,
    source,
    keyId: source === "api" ? args.keyId : null,
    linkCode: source === "link" ? (args.linkCode ?? null) : null,
    linkBind: source === "link" ? (args.linkBind ?? null) : null,
    vaultFee: vaultFee == null ? null : vaultFee.toString(),
    vaultFeeUsd: micros(vaultFeeUsdMicros),
    asset: kind === "private_payment" || !args.edge ? null : solana ? args.edge.asset : (getAddress(args.edge.asset as Address) as Address),
    symbol: info?.symbol ?? null,
    decimals: info?.decimals ?? null,
    amount: kind === "private_payment" || !args.edge ? null : args.edge.amount.toString(),
    volumeUsd: micros(c.volumeUsdMicros),
    feeUsd: micros(c.feeUsdMicros),
    feeToken: c.feeToken == null ? null : c.feeToken.toString(),
    feeBasis: describeFee(kind, partner.fees),
  };
  const json = JSON.stringify(record);
  const lastField = `last|${tierOf(net.key)}`;

  // A private payment never moves "last": its time would point at it on chain.
  // A transaction counted at its own (earlier) time never moves "last" back.
  let setLast = kind !== "private_payment";
  if (setLast && args.now !== undefined) {
    const prev = Number(await kv1(["HGET", k("stats2", partner.id), lastField]));
    setLast = !(Number.isFinite(prev) && prev >= now);
  }

  const cmds: KvCommand[] = [
    ["LPUSH", k("events", partner.id), json],
    ["LTRIM", k("events", partner.id), 0, EVENTS_MAX - 1],
    ["SET", k("txrec", net.chainId, txHash), JSON.stringify({ partnerId: partner.id, json }), "EX", TX_TTL_SEC],
    ...counterCommands(partner.id, record, 1n),
  ];
  if (setLast) cmds.push(["HSET", k("stats2", partner.id), lastField, now]);
  await kv(cmds);
  return { recorded: true, record };
}

/**
 * Claims a transaction for a partner without counting it: a swap's refund or exit sent
 * with its key. It brings money back and is no one's swap or deposit, and once claimed
 * it can't be attributed as either. True when this call claimed it.
 */
/** How a transaction is written in keys: an EVM hash lowercased, a Solana signature as it is. */
function txTag(txHash: string): string {
  return txHash.startsWith("0x") ? txHash.toLowerCase() : txHash;
}

export async function claimTransaction(partner: Pick<Partner, "id">, chainId: number, txHash: string): Promise<boolean> {
  const [claim] = await kv([["SET", k("tx", chainId, txTag(txHash)), partner.id, "NX", "EX", TX_TTL_SEC]]);
  return claim === "OK";
}

/** Who a transaction is attributed to, if anyone. */
export async function attributedTo(chainId: number, txHash: string): Promise<string | null> {
  const v = await kv1(["GET", k("tx", chainId, txTag(txHash))]);
  return typeof v === "string" ? v : null;
}

/** Who a transaction was counted to, and its record; null when it was not counted (or only claimed). */
export async function countedRecord(chainId: number, txHash: string): Promise<{ partnerId: string; record: ActivityRecord } | null> {
  const raw = jsonOf<{ partnerId: string; json: string }>(await kv1(["GET", k("txrec", chainId, txTag(txHash))]));
  const record = raw ? jsonOf<ActivityRecord>(raw.json) : null;
  return raw && record ? { partnerId: raw.partnerId, record: normalized(record) } : null;
}

/**
 * Takes a counted transaction back from its partner, exactly as it was counted,
 * and frees its claim: for a cash out to another partner's own address, which the
 * on-chain match gives to that partner (lib/partnerBackfill), or for a relayed one whose
 * transaction reverted (lib/partnerRelay). Null when it was not counted.
 *
 * The record is taken with GETDEL, so of two reversals of one transaction at once only
 * one finds it, and its counters come off once. An account deleted for good
 * (lib/partnerDelete) has neither its record nor a removal mark: its counters are gone,
 * and are never written back here, so only its claim is freed.
 */
export async function reverseActivity(chainId: number, txHash: string): Promise<{ partnerId: string; record: ActivityRecord } | null> {
  const h = txTag(txHash);
  const raw = jsonOf<{ partnerId: string; json: string }>(await kv1(["GETDEL", k("txrec", chainId, h)]));
  const record = raw ? jsonOf<ActivityRecord>(raw.json) : null;
  if (!raw || !record) return null;
  const [hasRecord, hasMark] = await kv([
    ["EXISTS", k("partner", raw.partnerId)],
    ["EXISTS", k("removed", raw.partnerId)],
  ]);
  const deleted = Number(hasRecord) === 0 && Number(hasMark) === 0;
  await kv([
    ...(deleted ? [] : counterCommands(raw.partnerId, normalized(record), -1n)),
    ["LREM", k("events", raw.partnerId), 0, raw.json],
    ["DEL", k("tx", chainId, h)],
  ]);
  return { partnerId: raw.partnerId, record: normalized(record) };
}

/**
 * Counters written before this layout (stats:<id>, mainnet and testnet together)
 * are replayed once into stats2 from the account's own activity list, each record
 * under its own network and day. An account with more older activity than the list
 * keeps (200) gets the flag "partial:<missing>", which the admin view shows.
 */
export async function ensureMigrated(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const flags = await kv(ids.map((id) => ["GET", k("v2", id)] as KvCommand));
  for (let i = 0; i < ids.length; i++) {
    if (typeof flags[i] === "string") continue;
    await migrateOne(ids[i]!);
  }
}

async function migrateOne(id: string): Promise<void> {
  const [lock] = await kv([["SET", k("v2lock", id), "1", "NX", "EX", 60]]);
  if (lock !== "OK") return;
  try {
    const [rawList, v1] = await kv([
      ["LRANGE", k("events", id), 0, -1],
      ["HGETALL", k("stats", id)],
    ]);
    const legacy = (Array.isArray(rawList) ? rawList : [])
      .map((r) => jsonOf<ActivityRecord>(r))
      .filter((r): r is ActivityRecord => Boolean(r) && r!.v !== 2)
      .map(normalized);
    const cmds: KvCommand[] = [];
    const last: Partial<Record<Tier, number>> = {};
    for (const r of legacy) {
      cmds.push(...counterCommands(id, r, 1n));
      if (r.kind === "private_payment") continue; // never sets "last" (see recordActivity)
      const t = tierOf(r.network);
      last[t] = Math.max(last[t] ?? 0, r.ts);
    }
    const prev = hashNumbers(await kv1(["HGETALL", k("stats2", id)]));
    for (const t of TIERS) {
      if (last[t] && !(prev[`last|${t}`] >= last[t]!)) cmds.push(["HSET", k("stats2", id), `last|${t}`, last[t]!]);
    }
    const old = hashNumbers(v1);
    const counted = ACTIVITY_KINDS.reduce((n, kind) => n + (old[`n:${kind}`] ?? 0), 0);
    cmds.push(["SET", k("v2", id), counted > legacy.length ? `partial:${counted - legacy.length}` : "1"]);
    await kv(cmds);
  } finally {
    await kv1(["DEL", k("v2lock", id)]).catch(() => undefined);
  }
}

/** "partial:<n>" when an account's older activity outran its list; null otherwise. */
export async function migrationNote(id: string): Promise<string | null> {
  return (await migrationNotes([id]))[0]!;
}

/** migrationNote for many partners, in the same order and one round trip. */
export async function migrationNotes(ids: string[]): Promise<(string | null)[]> {
  const raw = await kv(ids.map((id) => ["GET", k("v2", id)] as KvCommand));
  return ids.map((_, i) => {
    const v = raw[i];
    return typeof v === "string" && v.startsWith("partial:") ? v : null;
  });
}

// ---------------------------------------------------------------- summaries

export type KindTotals = {
  count: number;
  volumeUsd: number;
  commissionUsd: number;
  unpriced: number;
  /** The vault's own cash-out fee on these, USD of the priced ones. */
  vaultFeeUsd: number;
  /** Ones that paid the vault a fee with no USD price for it. */
  vaultFeeUnpriced: number;
};

/** One source's share: counts, USD volume of public edges and the vault's fee, by kind and in all. */
export type SourceTotals = {
  counts: Record<ActivityKind, number>;
  /** Of `counts`, the link counts the payer's wallet registered (attribution grade); the rest of a link's are relay-bound. */
  walletBound: Record<ActivityKind, number>;
  /** USD of priced public edges (deposits, cash outs, swaps' inputs), by kind. */
  volumeUsdByKind: Record<ActivityKind, number>;
  vaultFeeUsdByKind: Record<ActivityKind, number>;
  volumeUsd: number;
  vaultFeeUsd: number;
};

export type AssetTotals = {
  network: PartnerNetworkKey;
  chainId: number;
  /** An EVM token address, or a Solana mint. */
  asset: string;
  symbol: string;
  /** Whole tokens, as decimal strings (six places at most): what deposits and cash outs moved. */
  volume: string;
  /** The setting's fees in this token. */
  commission: string;
  /** Whole tokens: the inputs of private swaps in this token. */
  swapVolume: string;
  /** Whole tokens: the vault's own cash-out fee on these (cash outs and swaps). */
  vaultFee: string;
  /** Whole tokens moved, per kind. */
  byKind: Record<"cash_out" | "deposit" | "private_swap", string>;
};

/** One day's counts for one network, source and kind. */
export type DayRow = {
  network: PartnerNetworkKey;
  source: ActivitySource;
  kind: ActivityKind;
  count: number;
  /** null for private payments (no amount) and when nothing was priced (testnet). */
  volumeUsd: number | null;
  vaultFeeUsd: number;
};

export type DayTotals = {
  day: string;
  privatePayments: number;
  cashOuts: number;
  deposits: number;
  /** Private swaps. */
  swaps: number;
  /** USD of priced deposits and cash outs (swaps are not in it). */
  volumeUsd: number;
  /** USD of priced swap inputs. */
  swapVolumeUsd: number;
  commissionUsd: number;
  /** The vault's own fee on that day's cash outs and swaps, priced ones. */
  vaultFeeUsd: number;
  /** That day's activity by source and kind. */
  bySource: Record<ActivitySource, SourceTotals>;
  /** That day's activity by network, source and kind (for the CSV). */
  rows: DayRow[];
};

export type PartnerStats = {
  /** Every figure here is for this tier only. */
  tier: Tier;
  totals: {
    privatePayments: number;
    cashOuts: number;
    deposits: number;
    /** Private swaps. */
    privateSwaps: number;
    /** USD of priced deposits and cash outs. Swaps are counted apart, in swapVolumeUsd. 0 on testnet. */
    publicVolumeUsd: number;
    /** USD of the priced inputs of private swaps (each swap's asset and amount in). */
    swapVolumeUsd: number;
    /** The setting's fee in USD (what it puts on these, not proof it was paid), every kind, priced only. */
    commissionUsd: number;
    /** Deposits, cash outs and swaps with no USD price (counted, not valued): every one on testnet. */
    unpriced: number;
    /** The vault's own cash-out fee these brought in, USD of the priced ones. */
    vaultFeeUsd: number;
    /** Cash outs and swaps whose vault fee has no USD price. */
    vaultFeeUnpriced: number;
  };
  byKind: Record<ActivityKind, KindTotals>;
  bySource: Record<ActivitySource, SourceTotals>;
  /** The tier's networks only. */
  byNetwork: Partial<Record<PartnerNetworkKey, Record<ActivityKind, number>>>;
  /**
   * Per network of the tier: USD of its priced public edges (deposits, cash outs and
   * swap inputs) and how many had no price. Private payments carry no amount. Left
   * out by readers that predate it, so optional.
   */
  byNetworkValue?: Partial<Record<PartnerNetworkKey, { volumeUsd: number; unpriced: number }>>;
  byAsset: AssetTotals[];
  daily: DayTotals[];
  lastActivity: number | null;
};

function microString(v: number): string {
  const neg = v < 0;
  const s = Math.abs(Math.trunc(v)).toString().padStart(7, "0");
  const out = `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/\.?0+$/, "");
  return (neg ? "-" : "") + (out || "0");
}

export function lastDays(n: number, now = Date.now()): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(utcDay(now - i * 86_400_000));
  return out;
}

const zeroKinds = (): Record<ActivityKind, number> => ({ private_payment: 0, cash_out: 0, deposit: 0, private_swap: 0 });
const isKind = (s: string): s is ActivityKind => (ACTIVITY_KINDS as string[]).includes(s);
const isSource = (s: string): s is ActivitySource => (ACTIVITY_SOURCES as string[]).includes(s);

type Cell = { n: number; nw: number; usd: number; fee: number; vf: number; unp: number; vfu: number };
const emptyCell = (): Cell => ({ n: 0, nw: 0, usd: 0, fee: 0, vf: 0, unp: 0, vfu: 0 });

/** The tier's counter cells by network, source and kind, from one hash. */
function cellsOf(c: Record<string, number>, tier: Tier): Map<string, { network: PartnerNetworkKey; source: ActivitySource; kind: ActivityKind; cell: Cell }> {
  const out = new Map<string, { network: PartnerNetworkKey; source: ActivitySource; kind: ActivityKind; cell: Cell }>();
  for (const [field, v] of Object.entries(c)) {
    const parts = field.split("|");
    if (parts.length !== 4) continue;
    const [network, source, kind, metric] = parts as [string, string, string, string];
    if (!isPartnerNetworkKey(network) || !isSource(source) || !isKind(kind) || tierOf(network) !== tier) continue;
    if (!["n", "nw", "usd", "fee", "vf", "unp", "vfu"].includes(metric)) continue;
    const key = `${network}|${source}|${kind}`;
    const row = out.get(key) ?? { network, source, kind, cell: emptyCell() };
    row.cell[metric as keyof Cell] += v;
    out.set(key, row);
  }
  return out;
}

function sourcesOf(cells: ReturnType<typeof cellsOf>): Record<ActivitySource, SourceTotals> {
  const out = {} as Record<ActivitySource, SourceTotals>;
  for (const src of ACTIVITY_SOURCES) {
    const counts = zeroKinds();
    const walletBound = zeroKinds();
    const volumeUsdByKind = zeroKinds();
    const vaultFeeUsdByKind = zeroKinds();
    for (const { source, kind, cell } of cells.values()) {
      if (source !== src) continue;
      counts[kind] += cell.n;
      walletBound[kind] += cell.nw;
      volumeUsdByKind[kind] += cell.usd / 1e6;
      vaultFeeUsdByKind[kind] += cell.vf / 1e6;
    }
    const sum = (r: Record<ActivityKind, number>) => ACTIVITY_KINDS.reduce((s, kind) => s + r[kind], 0);
    out[src] = { counts, walletBound, volumeUsdByKind, vaultFeeUsdByKind, volumeUsd: sum(volumeUsdByKind), vaultFeeUsd: sum(vaultFeeUsdByKind) };
  }
  return out;
}

/** Turns a stats hash (and day hashes) into one tier's totals. Pure, for tests. */
export function summarizeStats(
  stats: Record<string, number>,
  days: { day: string; counters: Record<string, number> }[],
  tier: Tier = "mainnet"
): PartnerStats {
  const cells = cellsOf(stats, tier);
  const byKind = {} as Record<ActivityKind, KindTotals>;
  for (const kind of ACTIVITY_KINDS) {
    const t = { count: 0, volumeUsd: 0, commissionUsd: 0, unpriced: 0, vaultFeeUsd: 0, vaultFeeUnpriced: 0 };
    for (const { kind: k2, cell } of cells.values()) {
      if (k2 !== kind) continue;
      t.count += cell.n;
      t.volumeUsd += cell.usd / 1e6;
      t.commissionUsd += cell.fee / 1e6;
      t.unpriced += cell.unp;
      t.vaultFeeUsd += cell.vf / 1e6;
      t.vaultFeeUnpriced += cell.vfu;
    }
    byKind[kind] = t;
  }
  const byNetwork: Partial<Record<PartnerNetworkKey, Record<ActivityKind, number>>> = {};
  for (const net of PARTNER_NETWORK_KEYS) if (tierOf(net) === tier) byNetwork[net] = zeroKinds();
  for (const { network, kind, cell } of cells.values()) byNetwork[network]![kind] += cell.n;
  const byNetworkValue: Partial<Record<PartnerNetworkKey, { volumeUsd: number; unpriced: number }>> = {};
  for (const { network, kind, cell } of cells.values()) {
    if (kind === "private_payment") continue;
    const v = (byNetworkValue[network] ??= { volumeUsd: 0, unpriced: 0 });
    v.volumeUsd += cell.usd / 1e6;
    v.unpriced += cell.unp;
  }

  type Row = { volume: number; commission: number; swap: number; vaultFee: number; kinds: Record<string, number> };
  const assets = new Map<string, Row>();
  for (const [field, v] of Object.entries(stats)) {
    // an EVM token address (lowercased) or a Solana mint (base58)
    const m = /^a\|(\d+)\|(0x[0-9a-f]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})\|([a-z_]+)\|(vt|ft|vft)$/.exec(field);
    if (!m) continue;
    const key = `${m[1]}:${m[2]}`;
    const kind = m[3]!;
    const row = assets.get(key) ?? { volume: 0, commission: 0, swap: 0, vaultFee: 0, kinds: {} };
    if (m[4] === "vt") {
      row.kinds[kind] = (row.kinds[kind] ?? 0) + v;
      if (kind === "private_swap") row.swap += v;
      else row.volume += v;
    } else if (m[4] === "ft") row.commission += v;
    else row.vaultFee += v;
    assets.set(key, row);
  }
  const byAsset: AssetTotals[] = [];
  for (const [key, row] of assets) {
    const [chain, asset] = key.split(":") as [string, string];
    const net = partnerNetForChain(chain);
    if (!net || tierOf(net.key) !== tier) continue;
    const solana = isSolanaPartnerKey(net.key);
    if (solana === asset.startsWith("0x")) continue; // a mint on an EVM chain or an address on Solana: not ours
    byAsset.push({
      network: net.key,
      chainId: net.chainId,
      asset: solana ? asset : getAddress(asset as Address),
      symbol: partnerAssetInfo(net.key, asset)?.symbol ?? `${asset.slice(0, 6)}…${asset.slice(-4)}`,
      volume: microString(row.volume),
      commission: microString(row.commission),
      swapVolume: microString(row.swap),
      vaultFee: microString(row.vaultFee),
      byKind: {
        cash_out: microString(row.kinds.cash_out ?? 0),
        deposit: microString(row.kinds.deposit ?? 0),
        private_swap: microString(row.kinds.private_swap ?? 0),
      },
    });
  }
  byAsset.sort((a, b) => Number(b.volume) + Number(b.swapVolume) - (Number(a.volume) + Number(a.swapVolume)));

  const daily: DayTotals[] = days.map(({ day, counters }) => {
    const dc = cellsOf(counters, tier);
    const k = (kind: ActivityKind, m: keyof Cell) => [...dc.values()].filter((x) => x.kind === kind).reduce((s, x) => s + x.cell[m], 0);
    const rows: DayRow[] = [...dc.values()]
      .filter((x) => x.cell.n !== 0)
      .map((x) => ({
        network: x.network,
        source: x.source,
        kind: x.kind,
        count: x.cell.n,
        volumeUsd: x.kind === "private_payment" || (x.cell.usd === 0 && x.cell.unp > 0) ? null : x.cell.usd / 1e6,
        vaultFeeUsd: x.cell.vf / 1e6,
      }))
      .sort((a, b) => a.network.localeCompare(b.network) || a.source.localeCompare(b.source) || a.kind.localeCompare(b.kind));
    return {
      day,
      privatePayments: k("private_payment", "n"),
      cashOuts: k("cash_out", "n"),
      deposits: k("deposit", "n"),
      swaps: k("private_swap", "n"),
      volumeUsd: (k("cash_out", "usd") + k("deposit", "usd")) / 1e6,
      swapVolumeUsd: k("private_swap", "usd") / 1e6,
      commissionUsd: ACTIVITY_KINDS.reduce((s, kind) => s + k(kind, "fee"), 0) / 1e6,
      vaultFeeUsd: ACTIVITY_KINDS.reduce((s, kind) => s + k(kind, "vf"), 0) / 1e6,
      bySource: sourcesOf(dc),
      rows,
    };
  });

  return {
    tier,
    totals: {
      privatePayments: byKind.private_payment.count,
      cashOuts: byKind.cash_out.count,
      deposits: byKind.deposit.count,
      privateSwaps: byKind.private_swap.count,
      publicVolumeUsd: byKind.cash_out.volumeUsd + byKind.deposit.volumeUsd,
      swapVolumeUsd: byKind.private_swap.volumeUsd,
      commissionUsd: ACTIVITY_KINDS.reduce((s, kind) => s + byKind[kind].commissionUsd, 0),
      unpriced: byKind.cash_out.unpriced + byKind.deposit.unpriced + byKind.private_swap.unpriced,
      vaultFeeUsd: ACTIVITY_KINDS.reduce((s, kind) => s + byKind[kind].vaultFeeUsd, 0),
      vaultFeeUnpriced: ACTIVITY_KINDS.reduce((s, kind) => s + byKind[kind].vaultFeeUnpriced, 0),
    },
    byKind,
    bySource: sourcesOf(cells),
    byNetwork,
    byNetworkValue,
    byAsset,
    daily,
    lastActivity: stats[`last|${tier}`] ? stats[`last|${tier}`]! : null,
  };
}

export const STATS_DAYS = 14;
/** The most days a breakdown or an export reads: as long as day counters are kept. */
export const STATS_DAYS_MAX = 120;

/**
 * One partner's figures for one tier: totals, the last `days` days (14 unless
 * asked), and (optionally) the most recent activity on that tier.
 * `forPartner`: what the partner itself is shown. Private payments are never
 * listed one by one, and are counted only for days that have ended (UTC): today's
 * are left out of every figure until the day closes, and none ever moves
 * lastActivity, so no figure moves when one lands and none can be found on chain
 * by its time. Cash outs and swaps, public on chain, stay listed.
 */
export async function readPartnerStats(
  partnerId: string,
  opts: { recent?: number; days?: number; tier?: Tier; forPartner?: boolean } = {}
): Promise<PartnerStats & { recent: ActivityRecord[] }> {
  const tier = opts.tier ?? "mainnet";
  await ensureMigrated([partnerId]);
  const n = Math.max(1, Math.min(Math.trunc(opts.days ?? STATS_DAYS), STATS_DAYS_MAX));
  const days = lastDays(n);
  const recentN = Math.max(0, Math.min(opts.recent ?? 0, EVENTS_MAX));
  const cmds: KvCommand[] = [["HGETALL", k("stats2", partnerId)], ...days.map((d) => ["HGETALL", k("day2", partnerId, d)] as KvCommand)];
  if (recentN > 0) cmds.push(["LRANGE", k("events", partnerId), 0, EVENTS_MAX - 1]);
  const res = await kv(cmds);
  const stats = hashNumbers(res[0]);
  const dayRows = days.map((day, i) => ({ day, counters: hashNumbers(res[i + 1]) }));
  if (opts.forPartner) {
    // today's private payments wait for the day to close: out of the day and out of the totals
    const today = dayRows.find((d) => d.day === utcDay(Date.now()));
    if (today) {
      for (const [f, v] of Object.entries(today.counters)) {
        if (f.split("|")[2] !== "private_payment") continue;
        stats[f] = (stats[f] ?? 0) - v;
        today.counters[f] = 0;
      }
    }
  }
  const recentRaw = recentN > 0 ? (res[days.length + 1] as unknown[]) : [];
  // newest first by when it happened: a past one matched on chain is pushed with today's, but keeps its own time
  const recent = (Array.isArray(recentRaw) ? recentRaw : [])
    .map((r) => jsonOf<ActivityRecord>(r))
    .filter((r): r is ActivityRecord => Boolean(r))
    .map(normalized)
    .filter((r) => tierOf(r.network) === tier && !(opts.forPartner && r.kind === "private_payment"))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, recentN);
  return { ...summarizeStats(stats, dayRows, tier), recent };
}

export type PartnerTotals = PartnerStats["totals"] & { lastActivity: number | null; bySource: PartnerStats["bySource"] };

/**
 * Every partner's all-time totals for a tier in one round trip, for the admin list,
 * and the program's sum, which leaves out `outOfProgram` (accounts an admin hid).
 */
export async function readAllPartnerTotals(
  ids: string[],
  tier: Tier = "mainnet",
  outOfProgram: ReadonlySet<string> = new Set()
): Promise<{ byPartner: Record<string, PartnerTotals>; program: PartnerTotals }> {
  await ensureMigrated(ids);
  const res = ids.length ? await kv(ids.map((id) => ["HGETALL", k("stats2", id)] as KvCommand)) : [];
  const byPartner: Record<string, PartnerTotals> = {};
  const merged: Record<string, number> = {};
  ids.forEach((id, i) => {
    const h = hashNumbers(res[i]);
    const s = summarizeStats(h, [], tier);
    byPartner[id] = { ...s.totals, lastActivity: s.lastActivity, bySource: s.bySource };
    if (outOfProgram.has(id)) return;
    for (const [f, v] of Object.entries(h)) {
      if (f.startsWith("last|")) merged[f] = Math.max(merged[f] ?? 0, v);
      else merged[f] = (merged[f] ?? 0) + v;
    }
  });
  const all = summarizeStats(merged, [], tier);
  return { byPartner, program: { ...all.totals, lastActivity: all.lastActivity, bySource: all.bySource } };
}

// ---------------------------------------------------------------- CSV

const KIND_LABEL: Record<ActivityKind, string> = {
  private_payment: "Private payment",
  cash_out: "Cash out",
  deposit: "Deposit",
  private_swap: "Private swap",
};

/**
 * One cell. A cell a spreadsheet would run as a formula (=, +, -, @, a tab or a
 * carriage return first) gets an apostrophe in front, so it reads as text: a
 * partner's name is whatever they typed.
 */
export function csvCell(v: string | number | null | undefined): string {
  const raw = v == null ? "" : String(v);
  const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvLines = (rows: (string | number | null | undefined)[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

const usd2 = (n: number) => (Math.round(n * 1e6) / 1e6).toString();

/**
 * Per day, network, source and kind: count, USD volume and the vault's fee, one
 * row for each that had any activity, for one tier. Oldest day first. Testnet
 * rows carry no dollar figures: test tokens have no price.
 */
export function dailyCsv(partners: { id: string; name: string; daily: DayTotals[] }[]): string {
  const rows: (string | number)[][] = [["Date (UTC)", "Network", "Partner id", "Partner", "Source", "Kind", "Count", "Volume (USD)", "Vault fee (USD)"]];
  for (const p of partners) {
    for (const d of p.daily) {
      for (const r of d.rows) {
        const testnet = partnerNet(r.network).testnet;
        rows.push([
          d.day,
          partnerNet(r.network).name,
          p.id,
          p.name,
          SOURCE_LABEL[r.source],
          KIND_LABEL[r.kind],
          r.count,
          r.kind === "private_payment" ? "Hidden" : testnet || r.volumeUsd == null ? "Not priced" : usd2(r.volumeUsd),
          testnet ? "Not priced" : usd2(r.vaultFeeUsd),
        ]);
      }
    }
  }
  return csvLines(rows);
}

/** Whole tokens from smallest units, exact. */
export function units(raw: string | null | undefined, decimals: number | null | undefined): string {
  if (raw == null || decimals == null) return "";
  try {
    const v = BigInt(raw);
    const base = 10n ** BigInt(decimals);
    const frac = (v % base).toString().padStart(decimals, "0").replace(/0+$/, "");
    return frac ? `${v / base}.${frac}` : `${v / base}`;
  } catch {
    return "";
  }
}

/** One row per recorded transaction: only public facts. Newest first, as given. */
export function activityCsv(partners: { id: string; name: string; recent: ActivityRecord[] }[]): string {
  const rows: (string | number | null)[][] = [
    ["Time (UTC)", "Partner id", "Partner", "Source", "Network", "Chain id", "Kind", "Transaction", "Token", "Token address", "Amount", "Volume (USD)", "Vault fee", "Vault fee (USD)", "Link bound by"],
  ];
  for (const p of partners) {
    for (const r of p.recent) {
      const n = normalized(r);
      rows.push([
        new Date(n.ts).toISOString().replace("T", " ").slice(0, 19),
        p.id,
        p.name,
        SOURCE_LABEL[n.source ?? "api"],
        partnerNet(n.network).name,
        n.chainId,
        KIND_LABEL[n.kind],
        n.txHash,
        n.symbol ?? "",
        n.asset ?? "",
        units(n.amount, n.decimals),
        n.volumeUsd == null ? "" : usd2(n.volumeUsd),
        units(n.vaultFee, n.decimals),
        n.vaultFeeUsd == null ? "" : usd2(n.vaultFeeUsd),
        n.source === "link" ? (n.linkBind === "relay" ? "Relay" : n.linkBind === "wallet" ? "Payer's wallet" : "") : "",
      ]);
    }
  }
  return csvLines(rows);
}

/** What a partner's own record looks like over the wire. */
export function partnerView(p: Partner) {
  return {
    id: p.id,
    owner: getAddress(p.owner),
    name: p.name,
    website: p.website,
    x: p.x ?? null,
    /** Gloam's own route for the logo, and where it came from; null: show the initials. */
    logo: p.logo ? { source: p.logo.source, version: p.logo.version, url: logoUrl(p.id, p.logo) } : null,
    payout: p.payout,
    fees: p.fees,
    feeTo: p.feeTo ?? {},
    relayApproved: p.relayApproved === true,
    approvedName: p.approvedName ?? null,
    nameAwaitingApproval: (p.approvedName ?? null) !== p.name,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}
