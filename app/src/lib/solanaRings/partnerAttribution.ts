/**
 * Partner attribution on Solana: a partner's API key counts what its app does
 * on Gloam's Solana relay, the way the v1 relay counts it on the EVM networks.
 *
 * Counted from the chain, never from the request:
 *  - A send through /api/solana/relay with a key: once it has landed, the
 *    transaction is read (getTransaction) and classified by
 *    lib/solanaRings/metricsParse, from balances, as the admin's own Solana
 *    figures are. A private payment counts with nothing about it; a cash out
 *    with its asset and amount (public on chain); a private account bringing
 *    in money that arrived at its address, as a deposit. A registration or a
 *    merge counts as nothing. Only a transaction that landed is ever counted,
 *    so nothing is taken back later.
 *  - An add the main wallet sent itself (not through the relay): the partner's
 *    app reports its signature to /api/v1/deposits, which checks it on chain
 *    (metricsParse parseAddTx: one deposit of a listed asset, landed within the
 *    claim window) and counts it, first claim wins, as an EVM deposit is.
 *
 * A cash out through the SDK pays Gloam no fee (the pool is Helius's, and
 * only the app sends the cash-out fee, lib/solanaRings/cashOutFee), so a
 * counted cash out's vault fee is 0, known; the fee that follows an app cash
 * out is never counted as one. Server only; the chain and the store are injectable
 * for tests (scripts/selftest-solana-partner-attribution.mts).
 */
import type { KeyEnv } from "@/lib/apiKeys";
import { partnerNet, recordActivity, type ActivityKind, type ActivityRecord, type Partner, type SolanaPartnerKey } from "@/lib/partners";
import { SOLANA_RINGS_NETWORK, type RingsNetwork } from "./config";
import { awaitLanding, blockhashOfWire, sigStatusFrom, type Landing } from "./landing";
import { toFeeAddress, type SolEvent } from "./metrics";
import { SOLANA_FEE_RECIPIENT } from "./cashOutFee";
import { parseAddTx, parseRelayTx, type RpcTx } from "./metricsParse";

/** The partner network Gloam's Solana deployment serves. */
export function solanaPartnerKey(network: RingsNetwork = SOLANA_RINGS_NETWORK): SolanaPartnerKey {
  return network === "devnet" ? "solana-devnet" : "solana";
}

/** A live key on Solana mainnet, a test key on devnet. */
export function solanaKeyEnv(network: RingsNetwork = SOLANA_RINGS_NETWORK): KeyEnv {
  return network === "devnet" ? "test" : "live";
}

export type SolanaActivity = { kind: ActivityKind; edge: { asset: string; amount: bigint } | null };

/** What one Solana transaction counts as for a partner, or null when it counts as nothing. Pure. */
export function solanaActivityOf(e: SolEvent): SolanaActivity | null {
  const edge = e.m && e.v && /^\d+$/.test(e.v) && BigInt(e.v) > 0n ? { asset: e.m, amount: BigInt(e.v) } : null;
  switch (e.k) {
    case "pay":
      return { kind: "private_payment", edge: null };
    case "cashout":
      // the fee that follows a cash out is not another cash out, and a cash out to Gloam's own treasury is no partner's
      if (toFeeAddress(e, SOLANA_FEE_RECIPIENT)) return null;
      return edge ? { kind: "cash_out", edge } : null;
    case "bring":
    case "add":
      return edge ? { kind: "deposit", edge } : null;
    default:
      return null; // a registration, a merge, a failed or unknown transaction
  }
}

export type SolRpcCall = <T>(method: string, params: unknown[]) => Promise<T>;

/** A JSON-RPC call to `url` with a timeout; rejects on an error answer. */
export function solanaRpc(url: string, timeoutMs = 8_000): SolRpcCall {
  return async <T>(method: string, params: unknown[]): Promise<T> => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    const json = (await res.json()) as { result?: T; error?: { message?: string } };
    if (json.error || json.result === undefined) throw new Error(json.error?.message ?? `HTTP ${res.status}`);
    return json.result;
  };
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** One transaction, version 1 allowed; asked a few times, as it may not be readable the moment it lands. */
export async function readSolanaTx(rpc: SolRpcCall, signature: string, opts: { tries?: number; wait?: (ms: number) => Promise<void> } = {}): Promise<RpcTx | null> {
  const tries = opts.tries ?? 4;
  for (let i = 0; i < tries; i++) {
    const tx = await rpc<RpcTx | null>("getTransaction", [signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]).catch(() => null);
    if (tx && tx.meta && tx.transaction) return tx;
    if (i < tries - 1) await (opts.wait ?? sleep)(1_500);
  }
  return null;
}

export type SolanaAttribution =
  | { recorded: true; kind: ActivityKind; record: ActivityRecord }
  | { recorded: false; reason: "not_landed" | "not_found" | "not_billable" | "duplicate" | "storage_error"; kind?: ActivityKind; state?: Landing["state"] };

/**
 * What the relay does after it sent `signedTx` for a partner's key: keeps
 * rebroadcasting it until it lands (lib/solanaRings/landing), reads it from the
 * chain, and counts what it was. Never throws.
 */
export async function attributeRelayedSolana(
  args: { partner: Partner; keyId: string; signature: string; signedTx: string; relay: string; network?: RingsNetwork },
  deps: {
    rpc: SolRpcCall;
    /** Where the repeat sends go (a public RPC, lib/solanaRings/server rebroadcastRpcUrl); `rpc` when left out. */
    rebroadcastRpc?: SolRpcCall;
    record?: typeof recordActivity;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    maxMs?: number;
  }
): Promise<SolanaAttribution> {
  const wait = deps.sleep ?? sleep;
  try {
    const blockhash = blockhashOfWire(Buffer.from(args.signedTx, "base64"));
    const landing = await awaitLanding({
      sleep: wait,
      now: deps.now ?? Date.now,
      status: async () => {
        const r = await deps.rpc<{ value?: unknown[] }>("getSignatureStatuses", [[args.signature], { searchTransactionHistory: false }]);
        return sigStatusFrom((r.value?.[0] ?? null) as never);
      },
      blockhashValid: blockhash
        ? async () => (await deps.rpc<{ value: boolean }>("isBlockhashValid", [blockhash, { commitment: "confirmed" }])).value
        : null,
      rebroadcast: () => (deps.rebroadcastRpc ?? deps.rpc)<string>("sendTransaction", [args.signedTx, { encoding: "base64", skipPreflight: true, maxRetries: 0 }]),
      ...(deps.maxMs ? { maxMs: deps.maxMs } : {}),
    });
    if (landing.state !== "landed") return { recorded: false, reason: "not_landed", state: landing.state };
    return await countLanded(args, deps, (tx) => parseRelayTx(args.signature, tx, args.relay));
  } catch (e) {
    console.error("gloam_solana_attribution", e instanceof Error ? e.message : String(e));
    return { recorded: false, reason: "storage_error" };
  }
}

/**
 * An add a partner's app reports (/api/v1/deposits on Solana): counted when the
 * chain shows one deposit of a listed asset that landed within `maxAgeSec`.
 */
export async function attributeSolanaAdd(
  args: { partner: Partner; keyId: string; signature: string; relays: readonly string[]; maxAgeSec: number; network?: RingsNetwork },
  deps: { rpc: SolRpcCall; record?: typeof recordActivity; sleep?: (ms: number) => Promise<void>; nowSec?: () => number }
): Promise<SolanaAttribution | { recorded: false; reason: "not_a_deposit"; detail: string }> {
  const tx = await readSolanaTx(deps.rpc, args.signature, { wait: deps.sleep });
  if (!tx) return { recorded: false, reason: "not_found" };
  const nowSec = (deps.nowSec ?? (() => Math.floor(Date.now() / 1000)))();
  const v = parseAddTx(args.signature, tx, { relays: args.relays, nowSec, maxAgeSec: args.maxAgeSec });
  if (!v.ok) return { recorded: false, reason: "not_a_deposit", detail: v.reason };
  return countEvent(args, deps, v.event);
}

async function countLanded(
  args: { partner: Partner; keyId: string; signature: string; network?: RingsNetwork },
  deps: { rpc: SolRpcCall; record?: typeof recordActivity; sleep?: (ms: number) => Promise<void> },
  parse: (tx: RpcTx) => SolEvent
): Promise<SolanaAttribution> {
  const tx = await readSolanaTx(deps.rpc, args.signature, { wait: deps.sleep });
  if (!tx) return { recorded: false, reason: "not_found" };
  return countEvent(args, deps, parse(tx));
}

async function countEvent(
  args: { partner: Partner; keyId: string; signature: string; network?: RingsNetwork },
  deps: { record?: typeof recordActivity },
  e: SolEvent
): Promise<SolanaAttribution> {
  const a = solanaActivityOf(e);
  if (!a) return { recorded: false, reason: "not_billable" };
  const r = await (deps.record ?? recordActivity)({
    partner: args.partner,
    keyId: args.keyId,
    network: partnerNet(solanaPartnerKey(args.network)),
    kind: a.kind,
    txHash: args.signature,
    edge: a.edge,
    source: "api",
    // an SDK cash out pays Gloam no fee: the pool is Helius's
    vaultFee: a.kind === "cash_out" ? 0n : null,
  });
  return r.recorded ? { recorded: true, kind: a.kind, record: r.record } : { recorded: false, reason: "duplicate", kind: a.kind };
}
