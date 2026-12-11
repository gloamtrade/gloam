/**
 * Gloam names: @duke for a Gloam address (contracts/src/GloamNames.sol).
 *
 * One registry on Robinhood Chain mainnet points a name at the P-256 key inside
 * a Gloam address. That key receives on every network, so a name read there
 * pays on any of them. Its holder can add the ML-KEM-768 half of a post-quantum
 * (gloamr2) address in GloamNamesPQ, and the name then pays that address, so
 * payments to it are sealed twice. Names are paid for per year in $GLOAM, which
 * goes to the treasury. Every read goes through Robinhood Chain mainnet's own
 * RPC list, whichever network the app is on. Nothing here moves money.
 */
import { getAddress, isAddress, zeroAddress, type Address, type Hex } from "viem";
import { displayAmount } from "./amountShort";
import { scopedKey } from "./accountSlot";
import { classicAddress, isPostQuantumAddress, pqReceiveTagFromKeys, receiveTagFromPoint } from "./receiveTag";

/** The registry on Robinhood Chain mainnet (deployed 21 Nov 2026, block 119798738). Set to null to switch names off. */
export const GLOAM_NAMES_ADDRESS: Address | null = "0x62c435CE6886fa91e3b0e91500c6dC9219723457";

/**
 * GloamNamesPQ on Robinhood Chain mainnet (contracts/src/GloamNamesPQ.sol): a
 * name's holder adds the ML-KEM-768 half of a post-quantum Gloam address, and
 * the name pays that gloamr2 address. Deployed 11 Dec 2026 (block 135817767), no
 * owner. Set to null to read names from the registry alone (they then pay gloamr1
 * and the card never offers the step).
 */
export const NAMES_PQ_ADDRESS: Address | null = "0xEF8103d6563e0C292655c1a8a3624b3a6171cD4a";

/** Robinhood Chain mainnet, where the registry and $GLOAM live. */
export const GLOAM_NAMES_CHAIN_ID = 4663;

/** How many years one purchase can cover, as offered in the app. */
export const NAME_YEARS = [1, 2, 5] as const;

/** Grace after expiry (GRACE_PERIOD): the name still pays its holder and only renewal is open. */
export const NAME_GRACE_SECONDS = 30 * 24 * 60 * 60;

export const gloamNamesAbi = [
  {
    type: "function",
    name: "resolve",
    stateMutability: "view",
    inputs: [{ name: "name", type: "string" }],
    outputs: [
      { name: "holder", type: "address" },
      { name: "keyX", type: "bytes32" },
      { name: "keyY", type: "bytes32" },
      { name: "expires", type: "uint64" },
    ],
  },
  {
    type: "function",
    name: "available",
    stateMutability: "view",
    inputs: [
      { name: "name", type: "string" },
      { name: "account", type: "address" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "priceOf",
    stateMutability: "view",
    inputs: [
      { name: "name", type: "string" },
      { name: "years_", type: "uint256" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "register",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "string" },
      { name: "keyX", type: "bytes32" },
      { name: "keyY", type: "bytes32" },
      { name: "holder", type: "address" },
      { name: "years_", type: "uint256" },
    ],
    outputs: [{ name: "expires", type: "uint64" }],
  },
  {
    type: "function",
    name: "renew",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "string" },
      { name: "years_", type: "uint256" },
    ],
    outputs: [{ name: "expires", type: "uint64" }],
  },
  {
    type: "function",
    name: "setKey",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "string" },
      { name: "keyX", type: "bytes32" },
      { name: "keyY", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "transferName",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "string" },
      { name: "to", type: "address" },
    ],
    outputs: [],
  },
] as const;

/** GloamNamesPQ: the registry's record plus the ML-KEM-768 key, and the holder's two writes. */
export const gloamNamesPQAbi = [
  {
    type: "function",
    name: "resolve",
    stateMutability: "view",
    inputs: [{ name: "name", type: "string" }],
    outputs: [
      { name: "holder", type: "address" },
      { name: "keyX", type: "bytes32" },
      { name: "keyY", type: "bytes32" },
      { name: "expires", type: "uint64" },
      { name: "mlkemKey", type: "bytes" },
    ],
  },
  {
    type: "function",
    name: "setPQKey",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "string" },
      { name: "mlkemKey", type: "bytes" },
    ],
    outputs: [{ name: "pointer", type: "address" }],
  },
  {
    type: "function",
    name: "clearPQKey",
    stateMutability: "nonpayable",
    inputs: [{ name: "name", type: "string" }],
    outputs: [],
  },
] as const;

const NAME_RE = /^[a-z0-9_]{3,20}$/;

/** 3 to 20 characters, each a to z, 0 to 9 or underscore (validName in the registry). */
export function isValidName(name: string): boolean {
  return NAME_RE.test(name);
}

/**
 * The name the Pay box's To field holds: "@" then a name, any case, spaces
 * around ignored. "@Duke" is "duke". null for anything else, so plain words,
 * addresses and ENS names keep their own meaning.
 */
export function nameFromPayInput(input: string): string | null {
  const text = input.trim();
  if (!text.startsWith("@")) return null;
  const name = text.slice(1).toLowerCase();
  return isValidName(name) ? name : null;
}

/** What someone types when picking their own name: "@Duke" or "duke" both mean "duke". */
export function nameFromClaimInput(input: string): string {
  return input.trim().replace(/^@/, "").toLowerCase();
}

/**
 * Names the app never registers and never pays: Gloam's own, staff and
 * support words, and names people could use to pass as a chain, wallet or
 * stablecoin. Anyone can still write one into the registry directly, but no
 * Gloam screen reads it, so "pay @support" can never reach a stranger.
 */
const BLOCKED_NAMES = new Set([
  "glim", "glimbot",
  "support", "help", "helpdesk", "team", "admin", "administrator", "official", "security",
  "mod", "mods", "moderator", "staff", "dev", "devs", "developer", "developers",
  "founder", "cofounder", "ceo", "cto", "treasury", "owner", "root", "system",
  "airdrop", "airdrops", "claim", "claims", "reward", "rewards", "refund", "refunds", "giveaway",
  "verify", "verified", "verification", "wallet", "recovery", "service",
  "customercare", "customerservice", "info", "contact",
  "robinhood", "tempo", "base", "ethereum", "eth", "bnb", "binance", "coinbase",
  "metamask", "okx", "relay", "safe", "elysium", "kinetiq",
  "usdg", "usdc", "usdt", "tether", "circle", "helpcenter", "helpcentre",
]);

/** Blocked anywhere in a name: "the_support_desk", "realsupport_bot". Long enough not to hide inside real words. */
const BLOCKED_INSIDE = [
  "support", "official", "moderator", "helpdesk", "airdrop", "refund", "giveaway",
  "security", "recovery", "treasury", "verify", "verification", "customercare",
];

/** Blocked at the start or end of a name: "adminbob", "okx_wallet", "binance_team", "coinbase_help". */
const BLOCKED_EDGES = ["admin", "robinhood", "binance", "coinbase", "metamask", "okx", "kinetiq", "elysium", "tether"];

/** Blocked as any underscore-separated part: "x_admin_x", "help_center", "mod_jane". */
const BLOCKED_PARTS = new Set([
  ...BLOCKED_EDGES, "support", "help", "helpdesk", "official", "mod", "mods", "moderator", "staff",
  "security", "verify", "verified", "refund", "airdrop", "recovery", "treasury",
]);

/** "suport" for "support": doubled letters collapsed, checked against words of 5 letters or more. */
const collapse = (s: string) => s.replace(/(.)\1+/g, "$1");
const BLOCKED_COLLAPSED = new Set([...BLOCKED_NAMES].filter((w) => w.length >= 5).map(collapse));
const BLOCKED_INSIDE_COLLAPSED = BLOCKED_INSIDE.map(collapse);

/** Digits that pass for letters: "supp0rt", "h3lp", "4dmin". */
const LOOKALIKE: Record<string, string> = { "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g" };

/**
 * True for a name the app refuses: anything with "gloam" in it, the names
 * above, and the same with underscores, trailing digits, lookalike digits,
 * letters that pass for others ("rn" for "m", "vv" for "w", "l" for "i") or
 * a doubled letter dropped.
 */
export function isBlockedName(name: string): boolean {
  const parts = name.toLowerCase().split("_").filter(Boolean);
  if (parts.length > 1 && parts.some((p) => BLOCKED_PARTS.has(p.replace(/\d/g, (d) => LOOKALIKE[d] ?? d)))) return true;
  const plain = name.toLowerCase().replace(/_/g, "");
  const digits = [
    plain,
    plain.replace(/\d+$/, ""),
    plain.replace(/\d/g, (d) => LOOKALIKE[d] ?? d),
    plain.replace(/\d/g, (d) => (d === "1" ? "i" : (LOOKALIKE[d] ?? d))),
  ];
  const forms = digits.flatMap((f) => {
    const letters = f.replace(/rn/g, "m").replace(/vv/g, "w");
    return [f, letters, letters.replace(/l/g, "i")];
  });
  return forms.some((f) => {
    const c = collapse(f);
    return (
      c.includes("gloam") ||
      BLOCKED_NAMES.has(f) ||
      BLOCKED_COLLAPSED.has(c) ||
      BLOCKED_INSIDE_COLLAPSED.some((w) => c.includes(w)) ||
      BLOCKED_EDGES.some((w) => f.startsWith(w) || f.endsWith(w))
    );
  });
}

/** Why a name someone is typing cannot be registered, or null when it can be. */
export function nameProblem(name: string): string | null {
  if (!name) return null;
  if (name.length < 3) return "Names are at least 3 characters.";
  if (name.length > 20) return "Names are at most 20 characters.";
  if (!isValidName(name)) return "Use only letters, numbers and underscores.";
  if (isBlockedName(name)) return `@${name} isn't available.`;
  return null;
}

export type NameRecord = {
  name: string;
  /**
   * The Gloam address the name pays: post-quantum (gloamr2) when its holder
   * added the ML-KEM-768 half for the key it points at, else gloamr1.
   */
  tag: string;
  /** The classic (gloamr1) address of the P-256 key the registry stores: how a name is matched to an address. */
  classicTag: string;
  holder: Address;
  /** Unix seconds. Past it the name is in its grace period. */
  expires: number;
};

/**
 * One name's record: GloamNames.resolve's four values, or GloamNamesPQ.resolve's
 * five (the fifth the ML-KEM-768 key, "0x" when there is none).
 */
export type NameReader = (
  name: string
) => Promise<readonly [Address, Hex, Hex, bigint] | readonly [Address, Hex, Hex, bigint, Hex]>;

/**
 * GloamNamesPQ first (it adds the ML-KEM key), then the registry when that read
 * fails, which still gives the same person's gloamr1. Right before sealing to a
 * gloamr2 address pass strict: a failed GloamNamesPQ read then fails the lookup
 * instead of answering gloamr1, so a dropped read never seals a payment classically.
 * A read that works and has no ML-KEM key (the holder cleared it) still answers gloamr1.
 */
export function namesReader(readPq: NameReader | null, readRegistry: NameReader, opts: { strict?: boolean } = {}): NameReader {
  return async (name) => {
    if (readPq) {
      try {
        return await readPq(name);
      } catch (e) {
        if (opts.strict) throw e;
      }
    }
    return readRegistry(name);
  };
}

/**
 * The record for `name`; null when nobody holds it (never taken, or past its
 * grace period), the name is blocked, or the key does not make a whole Gloam
 * address; "failed" when the chain could not be read, which says nothing
 * about the name. An ML-KEM key that does not make a whole gloamr2 address is
 * left out, and the name pays its gloamr1 address. Never throws.
 */
export async function lookupNameRecord(name: string, read: NameReader): Promise<NameRecord | null | "failed"> {
  if (!isValidName(name) || isBlockedName(name)) return null;
  let raw: Awaited<ReturnType<NameReader>>;
  try {
    raw = await read(name);
  } catch {
    return "failed";
  }
  const [holder, x, y, expires] = raw;
  const mlkemKey = (raw as readonly unknown[])[4];
  if (!isAddress(holder) || holder === zeroAddress) return null;
  const classicTag = receiveTagFromPoint(x, y);
  if (!classicTag) return null;
  const pqTag = typeof mlkemKey === "string" && mlkemKey !== "0x" ? pqReceiveTagFromKeys(x, y, mlkemKey) : null;
  return { name, tag: pqTag ?? classicTag, classicTag, holder: getAddress(holder), expires: Number(expires) };
}

/**
 * The address to seal to when a name is read again right before a payment: the
 * fresh record's while it is still the same person, null when the name now points
 * somewhere else. The same P-256 key is the same person, whichever form each read
 * gave (a failed read of GloamNamesPQ falls back to the registry's gloamr1). Two
 * different post-quantum halves on that key are a change: the holder set a new one.
 */
export function nameStillPays(typed: string, fresh: Pick<NameRecord, "tag" | "classicTag">): string | null {
  if (fresh.tag === typed) return fresh.tag;
  if (classicAddress(typed) !== fresh.classicTag) return null;
  if (isPostQuantumAddress(typed) && isPostQuantumAddress(fresh.tag)) return null;
  return fresh.tag;
}

/** lookupNameRecord with a failed read treated as no record. Never throws. */
export async function readNameRecord(name: string, read: NameReader): Promise<NameRecord | null> {
  const record = await lookupNameRecord(name, read);
  return record === "failed" ? null : record;
}

/** True once the paid time is over (the name still pays its holder during the grace period). */
export function nameExpired(record: Pick<NameRecord, "expires">, nowSeconds = Date.now() / 1000): boolean {
  return nowSeconds > record.expires;
}

/** "5.00", "2.50", "1,200.00": $GLOAM on screen, two places, cut down (lib/amountShort displayAmount). */
export function gloamAmount(wei: bigint): string {
  return displayAmount(wei, 18);
}

/** "12 March 2027" for an expiry in unix seconds. */
export function nameDate(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

// ---------------------------------------------------------------- this browser's names

/**
 * Names bought or checked by the signed-in account in this browser. Only the
 * names: the chain holds the rest. Each sign-in has its own list (lib/accountSlot).
 */
export const MINE_KEY = "gloam.names.mine.v1";

export function loadMyNames(): string[] {
  if (typeof window === "undefined") return [];
  const key = scopedKey(MINE_KEY);
  if (!key) return [];
  try {
    const raw = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(raw) ? raw.filter((n): n is string => typeof n === "string" && isValidName(n)) : [];
  } catch {
    return [];
  }
}

function saveMyNames(names: string[]) {
  const key = scopedKey(MINE_KEY);
  if (!key) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(names.slice(0, 20)));
  } catch {
    /* private mode: the name still works, it just is not listed here next time */
  }
}

export function rememberMyName(name: string) {
  if (!isValidName(name)) return;
  saveMyNames([name, ...loadMyNames().filter((n) => n !== name)]);
}

export function forgetMyName(name: string) {
  saveMyNames(loadMyNames().filter((n) => n !== name));
}
