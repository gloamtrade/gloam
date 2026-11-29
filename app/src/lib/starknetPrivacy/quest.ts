/**
 * The Gloam quest on Starknet Quest (starknet.quest, by LFG Labs), the pure
 * part: shared by the browser, the routes under /api/starknet/quest and the
 * self-test (scripts/selftest-starknet-quest.mts).
 *
 * Starknet Quest checks a "custom_api" task by asking a URL with the Starknet
 * wallet the person connected there, and passing it when the answer matches a
 * pattern. Gloam people never need a Starknet wallet: their private account on
 * Starknet is an OpenZeppelin account made from their Gloam key
 * (lib/starknetPrivacy/account). So the person links the two: the private
 * account's own Stark key signs linkMessageHash(wallet, account), which proves
 * they hold the account. The wallet side is only pasted, not proven.
 *
 * What a linked account has done is read from the pool's own events:
 *  - open: a ViewingKeySet for the account (its open), in a transaction sent
 *    by Gloam's relay.
 *  - deposit: the sum of its USDC Deposit events in transactions sent by
 *    Gloam's relay, at least the quest's minimum.
 * Only transactions Gloam's relay sent count, so an account opened or funded
 * some other way does not pass.
 *
 * Changing the domain or the hash's inputs changes every link's signature.
 */
import { ec, hash, num, shortString } from "starknet";
import { accountAddress } from "./account";
import { STARKNET_ACCOUNT_CLASS_HASH, sameStarknetAddress } from "./config";

/** Part of every link's signed hash: never change it. */
export const QUEST_LINK_DOMAIN = "gloam/starknet-quest/v1";

export type QuestStep = "open" | "deposit";
export const QUEST_STEPS: readonly QuestStep[] = ["open", "deposit"];

export function isQuestStep(v: unknown): v is QuestStep {
  return v === "open" || v === "deposit";
}

/** The pool's event selectors (privacy::events::ViewingKeySet and Deposit, read from its class 2026-11-29). */
export const VIEWING_KEY_SET_SELECTOR = num.toHex(hash.getSelectorFromName("ViewingKeySet"));
export const DEPOSIT_SELECTOR = num.toHex(hash.getSelectorFromName("Deposit"));

const FELT_LIMIT = 1n << 251n;
const CURVE_ORDER: bigint = ec.starkCurve.CURVE.n;
const U128 = 1n << 128n;

/**
 * A Starknet address in one form (0x, lower case, no leading zeros), or null
 * when it is not one: 0x and 1 to 64 hex digits, above 0 and below 2^251.
 * Starknet Quest sends the wallet padded to 64 digits; the app sends it short.
 */
export function questAddress(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(t)) return null;
  const n = BigInt(t);
  return n > 0n && n < FELT_LIMIT ? num.toHex(n) : null;
}

/** A felt from 0x hex or decimal, or null. */
function felt(v: unknown): bigint | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!/^(0x[0-9a-fA-F]{1,64}|\d{1,78})$/.test(t)) return null;
  const n = BigInt(t);
  return n < FELT_LIMIT ? n : null;
}

/** What the account's key signs: poseidon(domain, wallet, account). Throws on an address that isn't one. */
export function linkMessageHash(wallet: string, account: string): string {
  const w = questAddress(wallet);
  const a = questAddress(account);
  if (!w || !a) throw new Error("That isn't a Starknet address.");
  return num.toHex(BigInt(hash.computePoseidonHashOnElements([shortString.encodeShortString(QUEST_LINK_DOMAIN), w, a])));
}

export type QuestLink = {
  /** The Starknet wallet connected on Starknet Quest. */
  wallet: string;
  /** The Gloam private account on Starknet. */
  account: string;
  /** The account's public key (its Stark key, the x coordinate). */
  publicKey: string;
  /** The account key's signature of linkMessageHash(wallet, account). */
  signature: [string, string];
};

/** The link, signed in the browser by the open account's key (which stays in its session). */
export function signLink(accountKey: bigint, publicKey: string, wallet: string, account: string): QuestLink {
  const w = questAddress(wallet);
  const a = questAddress(account);
  if (!w || !a) throw new Error("That isn't a Starknet address.");
  const sig = ec.starkCurve.sign(linkMessageHash(w, a), num.toHex(accountKey));
  return { wallet: w, account: a, publicKey: num.toHex(BigInt(publicKey)), signature: [num.toHex(sig.r), num.toHex(sig.s)] };
}

/**
 * True only when the public key is the account's (accountAddress, the same
 * address the relay deploys) and the signature is that key's over
 * linkMessageHash(wallet, account). A Stark key is the x coordinate alone, so
 * both points with that x are tried, as Starknet's own ECDSA check does.
 */
export function verifyLink(input: { wallet?: unknown; account?: unknown; publicKey?: unknown; signature?: unknown }, classHash = STARKNET_ACCOUNT_CLASS_HASH): boolean {
  const wallet = questAddress(input.wallet);
  const account = questAddress(input.account);
  const pub = felt(input.publicKey);
  if (!wallet || !account || pub === null || pub === 0n) return false;
  if (!Array.isArray(input.signature) || input.signature.length !== 2) return false;
  const r = felt(input.signature[0]);
  const s = felt(input.signature[1]);
  if (r === null || s === null || r === 0n || s === 0n || r >= CURVE_ORDER || s >= CURVE_ORDER) return false;
  let derived: string;
  try {
    derived = accountAddress(num.toHex(pub), classHash);
  } catch {
    return false;
  }
  if (!sameStarknetAddress(derived, account)) return false;
  const msg = linkMessageHash(wallet, account);
  const x = pub.toString(16).padStart(64, "0");
  const sig = new ec.starkCurve.Signature(r, s);
  for (const prefix of ["02", "03"]) {
    try {
      if (ec.starkCurve.verify(sig, msg, prefix + x)) return true;
    } catch {
      // not a point on the curve with this x
    }
  }
  return false;
}

// ---------------------------------------------------------------- what an account has done

/** One pool event as the node returns it, with the sender of its transaction (null when unread). */
export type QuestEvent = { keys: string[]; data: string[]; sender: string | null };

const big = (v: string | undefined): bigint | null => {
  try {
    return v === undefined ? null : BigInt(v);
  } catch {
    return null;
  }
};

/**
 * The relays whose transactions count: Gloam's relay now (relayKeys in
 * lib/starknetPrivacy/server) and any older ones listed, comma separated, in
 * STARKNET_QUEST_RELAYS. One form each, no repeats, anything malformed left out.
 */
export function questRelays(current: string | null | undefined, extra: string | undefined): string[] {
  const out = new Set<string>();
  for (const v of [current ?? "", ...(extra ?? "").split(",")]) {
    const a = questAddress(v);
    if (a) out.add(a);
  }
  return [...out];
}

export type QuestEligibility = {
  /** A ViewingKeySet for the account, sent by a relay. */
  opened: boolean;
  /** Its USDC Deposit amounts sent by a relay, base units. */
  deposited: bigint;
  eligible: Record<QuestStep, boolean>;
};

/**
 * Where an account stands, from the pool's events: opened when a ViewingKeySet
 * names it, deposited the sum of the Deposit amounts that name it and `token`;
 * each only from a transaction one of `relays` sent. Events for another
 * account, another token or with another selector are left out.
 */
export function questEligibility(input: {
  account: string;
  token: string;
  relays: readonly string[];
  viewingKeySets: readonly QuestEvent[];
  deposits: readonly QuestEvent[];
  min: bigint;
}): QuestEligibility {
  const account = big(input.account);
  const token = big(input.token);
  const relays = new Set(input.relays.map((r) => big(r)).filter((r): r is bigint => r !== null));
  const byRelay = (e: QuestEvent) => {
    const s = big(e.sender ?? undefined);
    return s !== null && relays.has(s);
  };
  const opened =
    account !== null &&
    input.viewingKeySets.some((e) => big(e.keys[0]) === BigInt(VIEWING_KEY_SET_SELECTOR) && big(e.keys[1]) === account && byRelay(e));
  let deposited = 0n;
  if (account !== null && token !== null) {
    for (const e of input.deposits) {
      if (big(e.keys[0]) !== BigInt(DEPOSIT_SELECTOR) || big(e.keys[1]) !== account || big(e.keys[2]) !== token || !byRelay(e)) continue;
      const amount = big(e.data[0]);
      if (amount === null || amount < 0n || amount >= U128) continue;
      deposited += amount;
    }
  }
  return { opened, deposited, eligible: { open: opened, deposit: deposited > 0n && deposited >= input.min } };
}

/** The pool's event filters for one account: its opens, and its deposits of `token`. */
export function questEventKeys(account: string, token: string): Record<QuestStep, string[][]> {
  const a = num.toHex(BigInt(account));
  return {
    open: [[VIEWING_KEY_SET_SELECTOR], [a]],
    deposit: [[DEPOSIT_SELECTOR], [a], [num.toHex(BigInt(token))]],
  };
}
