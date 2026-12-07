/**
 * One transaction Gloam's Starknet relay sent, read for /admin
 * (lib/starknetPrivacy/metrics). Pure: the server hands it the receipt and
 * the block's time (metricsServer), the self-test the relay's real receipts.
 *
 * What a receipt is read as, from the events it carries, first match wins:
 *  - failed: it reverted, so it moved nothing.
 *  - other: the relay did not pay its gas (some other sender), or nothing
 *    below matched (the relay's own deploy, an approve).
 *  - add: the pool's Deposit: a private account put money in. Its account,
 *    token and amount are public.
 *  - cashout: the pool's Withdrawal to someone other than the relay: the
 *    wallet paid and the amount it got. Through Circle (a DepositForBurn in
 *    the same transaction) the money goes on to another chain: the amount is
 *    what was burned for it (taken out, less Gloam's burn fee), and the
 *    one-time account it passed through is no one's wallet, so none is kept.
 *  - open: the pool's ViewingKeySet: a private account set up (free).
 *  - pay: the pool's NoteUsed with nothing paid out but Gloam's fee: a private
 *    payment. Never an amount: the pool hides it.
 *  - mint: Circle minted USDC into a private account from another chain (a
 *    USDC Transfer from 0), the first half of a bring-in; its add follows.
 *  - deploy: the Universal Deployer made a private account (before its open).
 * Whatever it was, Gloam's fee is what the relay was paid in the listed
 * tokens (USDC) in that transaction, and the pool's flows are every Deposit
 * in and every Withdrawal out, for net in.
 */
import { hash, num } from "starknet";
import { STARKNET_CCTP } from "./cctp";
import { STARKNET_STRK, STARKNET_UDC, starknetConfig } from "./config";
import type { SnEvent, SnFlow } from "./metrics";

const sel = (name: string) => BigInt(hash.getSelectorFromName(name));

/** The event selectors read (ERC20, the pool's privacy::events, Circle's TokenMessengerMinterV2, the Universal Deployer). */
export const SN_SELECTORS = {
  transfer: sel("Transfer"),
  viewingKeySet: sel("ViewingKeySet"),
  deposit: sel("Deposit"),
  withdrawal: sel("Withdrawal"),
  noteUsed: sel("NoteUsed"),
  depositForBurn: sel("DepositForBurn"),
  contractDeployed: sel("ContractDeployed"),
} as const;

export type RpcEvent = { from_address: string; keys: string[]; data: string[] };

/** What starknet_getTransactionReceipt answers, as far as it is read. */
export type RpcReceipt = {
  transaction_hash?: string;
  type?: string;
  execution_status?: string;
  block_number?: number;
  actual_fee?: { amount: string; unit?: string };
  events?: RpcEvent[];
};

export type ParseContext = {
  /** Gloam's relays: the transaction's gas was paid by one of them. */
  relays: readonly string[];
  pool: string;
  /** The tokens a fee or a mint is read in (USDC). */
  tokens: readonly string[];
  /** Circle's TokenMessengerMinterV2 (DepositForBurn), or null with no CCTP. */
  cctpMinter: string | null;
  udc: string;
  strk: string;
};

/** What mainnet's transactions are read against. */
export function mainnetParseContext(relays: readonly string[]): ParseContext {
  const cfg = starknetConfig("mainnet");
  return {
    relays,
    pool: cfg.pool ?? "",
    tokens: cfg.tokens.map((t) => t.address),
    cctpMinter: STARKNET_CCTP.mainnet.tokenMessengerMinter,
    udc: STARKNET_UDC,
    strk: STARKNET_STRK,
  };
}

const big = (v: string | undefined): bigint | null => {
  try {
    return v == null || v === "" ? null : BigInt(v);
  } catch {
    return null;
  }
};

/** An address or hash in one form: 0x, lower case, no leading zeros. */
export function snHex(v: string | bigint): string {
  return num.toHex(BigInt(v));
}

/** A u256 from its two felts (low, high). */
const u256 = (low: string | undefined, high: string | undefined): bigint => (big(low) ?? 0n) + ((big(high) ?? 0n) << 128n);

const addTo = (m: Map<string, bigint>, k: string, v: bigint) => m.set(k, (m.get(k) ?? 0n) + v);
const flows = (m: Map<string, bigint>): SnFlow[] | undefined =>
  m.size ? [...m.entries()].filter(([, v]) => v > 0n).map(([t, v]) => ({ t, v: v.toString() })) : undefined;

/** One relay transaction as /admin counts it. */
export function parseRelayReceipt(tx: string, r: RpcReceipt | null | undefined, at: { ts: number; block: number }, ctx: ParseContext): SnEvent {
  const base = { tx: snHex(tx), ts: at.ts, block: at.block };
  if (!r || r.execution_status !== "SUCCEEDED") return { ...base, k: "failed" };
  const events = r.events ?? [];
  const relays = new Set(ctx.relays.map((x) => big(x)).filter((x): x is bigint => x !== null));
  const pool = big(ctx.pool);
  const strk = big(ctx.strk);
  const udc = big(ctx.udc);
  const minter = ctx.cctpMinter ? big(ctx.cctpMinter) : null;
  const tokens = new Set(ctx.tokens.map((x) => big(x)).filter((x): x is bigint => x !== null));
  const S = SN_SELECTORS;

  // The relay sent it when it paid the gas: a STRK Transfer from a relay of exactly the fee charged.
  const gas = big(r.actual_fee?.amount);
  const paidByRelay = events.some(
    (e) => big(e.from_address) === strk && big(e.keys[0]) === S.transfer && relays.has(big(e.keys[1]) ?? -1n) && gas !== null && u256(e.data[0], e.data[1]) === gas
  );
  if (!paidByRelay) return { ...base, k: "other" };

  const fee = new Map<string, bigint>();
  const poolIn = new Map<string, bigint>();
  const poolOut = new Map<string, bigint>();
  const deposits: { acct: string; t: string; v: bigint }[] = [];
  const outs: { w: string; t: string; v: bigint }[] = [];
  /** Token Transfers from an address to a relay, to take Gloam's burn fee off a cash-out through Circle. */
  const toRelayFrom = new Map<string, bigint>();
  let opened: string | null = null;
  let noteUsed = false;
  let burned = false;
  let mint: { acct: string; t: string; v: bigint } | null = null;
  let deployed: string | null = null;

  for (const e of events) {
    const from = big(e.from_address);
    const k0 = big(e.keys[0]);
    if (from === null || k0 === null) continue;
    if (from === pool) {
      if (k0 === S.deposit && e.keys.length >= 3) {
        const v = big(e.data[0]) ?? 0n;
        const t = snHex(e.keys[2]!);
        deposits.push({ acct: snHex(e.keys[1]!), t, v });
        addTo(poolIn, t, v);
      } else if (k0 === S.withdrawal && e.keys.length >= 3) {
        const v = big(e.data[e.data.length - 1]) ?? 0n;
        const t = snHex(e.keys[2]!);
        addTo(poolOut, t, v);
        if (!relays.has(big(e.keys[1]) ?? -1n)) outs.push({ w: snHex(e.keys[1]!), t, v });
      } else if (k0 === S.viewingKeySet && e.keys.length >= 2) opened ??= snHex(e.keys[1]!);
      else if (k0 === S.noteUsed) noteUsed = true;
      continue;
    }
    if (tokens.has(from) && k0 === S.transfer && e.keys.length >= 3) {
      const src = big(e.keys[1]);
      const to = big(e.keys[2]);
      const v = u256(e.data[0], e.data[1]);
      const t = snHex(from);
      if (to !== null && relays.has(to)) {
        addTo(fee, t, v);
        if (src !== null) addTo(toRelayFrom, `${snHex(src)}:${t}`, v);
      } else if (src === 0n && to !== null && !mint) mint = { acct: snHex(to), t, v };
      continue;
    }
    if (minter !== null && from === minter && k0 === S.depositForBurn) burned = true;
    else if (udc !== null && from === udc && k0 === S.contractDeployed) deployed ??= e.data[0] ? snHex(e.data[0]) : null;
  }

  const extra = { fee: flows(fee), poolIn: flows(poolIn), poolOut: flows(poolOut) };
  const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

  if (deposits.length) {
    const first = deposits[0]!;
    const v = deposits.filter((d) => d.acct === first.acct && d.t === first.t).reduce((a, d) => a + d.v, 0n);
    return clean({ ...base, k: "add" as const, acct: first.acct, t: first.t, v: v.toString(), ...extra });
  }
  if (outs.length) {
    const first = outs[0]!;
    const mine = outs.filter((o) => o.t === first.t);
    if (burned) {
      // Through Circle: what the one-time accounts got, less what they paid the relay (Gloam's burn fee).
      const v = mine.reduce((a, o) => a + o.v - (toRelayFrom.get(`${o.w}:${o.t}`) ?? 0n), 0n);
      return clean({ ...base, k: "cashout" as const, t: first.t, v: (v > 0n ? v : 0n).toString(), cctp: true as const, ...extra });
    }
    const v = mine.filter((o) => o.w === first.w).reduce((a, o) => a + o.v, 0n);
    return clean({ ...base, k: "cashout" as const, w: first.w, t: first.t, v: v.toString(), ...extra });
  }
  if (opened) return clean({ ...base, k: "open" as const, acct: opened, ...extra });
  if (noteUsed) return clean({ ...base, k: "pay" as const, ...extra });
  const minted = mint as { acct: string; t: string; v: bigint } | null;
  if (minted) return clean({ ...base, k: "mint" as const, acct: minted.acct, t: minted.t, v: minted.v.toString(), ...extra });
  if (deployed) return clean({ ...base, k: "deploy" as const, acct: deployed, ...extra });
  return clean({ ...base, k: "other" as const, ...extra });
}
