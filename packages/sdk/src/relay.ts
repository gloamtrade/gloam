/**
 * Gloam relay client.
 *
 * Sends an already-proven private send, cash out or private swap through the
 * Gloam relay, so the sender's wallet (a person's or an agent's) never appears
 * next to the payment on a block explorer. The proof is the authorization and the cash-out
 * recipient is bound inside the proof, so a relay can only submit or refuse,
 * never redirect money. Deposits (shield) still come from the depositor's own
 * wallet, since that is where the money starts.
 */
import type { Address, Hex } from "viem";
import type { GloamIntent } from "./intents.js";
import type { VaultMove } from "./vaultMove.js";
import { assertSwapSendable, type SwapRelayCall } from "./swapIntent.js";

export const GLOAM_RELAY_URL = "https://www.gloam.trade/api/relay";

export interface RelayOptions {
  /** Relay endpoint; defaults to the hosted Gloam relay. */
  url?: string;
  /** Custom fetch (tests, edge runtimes). */
  fetch?: typeof fetch;
  /**
   * Gzip a long body (default true): see postRelayBody. A relay that does not
   * take gzip is sent the body again as it is, so this is only needed for one
   * that answers a gzipped body some other way.
   */
  gzip?: boolean;
}

/**
 * Relay bodies at least this long go gzipped (Content-Encoding: gzip). A
 * post-quantum swap carries about 0.4 MB of hex proofs, which gzip brings to
 * about half; a Groth16 send is under 2 KB and goes as it is.
 */
export const RELAY_GZIP_MIN_BYTES = 8 * 1024;

/**
 * `json` gzipped for the relay, or null to send it as it is: a short body, or a
 * runtime with no CompressionStream (Node 18 and later, Deno, Bun and current
 * browsers have it).
 */
async function gzipRelayBody(json: string) {
  const Gzip = (globalThis as { CompressionStream?: typeof CompressionStream }).CompressionStream;
  if (!Gzip || json.length < RELAY_GZIP_MIN_BYTES) return null;
  try {
    const gz = new Gzip("gzip");
    const writer = gz.writable.getWriter();
    // written while it is read below: the stream holds only a chunk or two
    const written = writer.write(new TextEncoder().encode(json)).then(() => writer.close());
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = gz.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      size += value.byteLength;
    }
    await written;
    const out = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * The relay refused a gzipped body without reading it, so nothing was sent and
 * the same body can go again as it is: a 415 (a coding it does not take), or the
 * 400 a relay from before gzip gives a body it can't parse as JSON (`/api/relay`:
 * "Invalid request."; `/api/v1/relay`: invalid_json).
 */
export function relayRefusedGzip(status: number, json: unknown): boolean {
  if (status === 415) return true;
  if (status !== 400 || !json || typeof json !== "object") return false;
  const error = (json as { error?: unknown }).error;
  if (error === "Invalid request.") return true;
  return !!error && typeof error === "object" && (error as { code?: unknown }).code === "invalid_json";
}

/**
 * POST a relay body (JSON text) and read the answer. A body of RELAY_GZIP_MIN_BYTES
 * or more goes gzipped when the runtime can (`gzip` not false); if the relay
 * refused that copy unread (relayRefusedGzip), the same body goes once more as it
 * is. Nothing else is ever sent twice: a fetch that throws is passed on, since the
 * relay may have taken it. `json` is the answer's JSON, or null when it has none.
 */
export async function postRelayBody(
  f: typeof fetch,
  url: string,
  body: string,
  headers: Record<string, string>,
  gzip = true
): Promise<{ res: Response; json: unknown }> {
  const gz = gzip ? await gzipRelayBody(body) : null;
  if (gz) {
    const res = await f(url, { method: "POST", headers: { ...headers, "Content-Encoding": "gzip" }, body: gz });
    const json: unknown = await res.json().catch(() => null);
    if (!relayRefusedGzip(res.status, json)) return { res, json };
  }
  const res = await f(url, { method: "POST", headers, body });
  return { res, json: await res.json().catch(() => null) };
}

export interface RelayNetworkStatus {
  chainId: number;
  key: string;
  enabled: boolean;
  relayer: Address | null;
  memo: boolean;
  lowBalance: boolean;
  /** Gas is over the relay's ceiling on this chain: nothing is sent until it falls. */
  gasHigh?: boolean;
  /** Where gas is dear: the smallest one-hop private swap the relay sends right now, in dollars. */
  swapFloorUsd?: number | null;
}

export class GloamRelayError extends Error {
  constructor(
    message: string,
    public readonly code: string
  ) {
    super(message);
    this.name = "GloamRelayError";
  }
}

/** Relay answers that don't say a send stayed unsent: it may still land, so nothing kept for it can go. */
export const RELAY_MAYBE_SENT: ReadonlySet<string> = new Set(["maybe_sent", "rpc", "network", "error", "internal", "in_flight"]);

async function post(body: Record<string, unknown>, opts: RelayOptions = {}): Promise<Hex> {
  const f = opts.fetch ?? fetch;
  const payload = JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  let res: Response;
  let answer: unknown;
  try {
    ({ res, json: answer } = await postRelayBody(f, opts.url ?? GLOAM_RELAY_URL, payload, { "Content-Type": "application/json" }, opts.gzip !== false));
  } catch (e) {
    // A dropped connection can come after the relay took the request and sent it.
    throw new GloamRelayError(`No answer from the relay: ${e instanceof Error ? e.message : String(e)}`, "maybe_sent");
  }
  const json = (answer ?? {}) as { ok?: boolean; hash?: Hex; error?: string; code?: string };
  if (!res.ok || !json.ok || !json.hash) {
    throw new GloamRelayError(json.error ?? `Relay error (${res.status})`, json.code ?? "error");
  }
  return json.hash;
}

/** Which networks the relay can submit on right now. */
export async function relayStatus(opts: RelayOptions = {}): Promise<RelayNetworkStatus[]> {
  const f = opts.fetch ?? fetch;
  const res = await f(opts.url ?? GLOAM_RELAY_URL, { method: "GET" });
  const json = (await res.json().catch(() => ({}))) as { networks?: RelayNetworkStatus[] };
  return Array.isArray(json.networks) ? json.networks : [];
}

/**
 * Submit a built private_send or unshield intent (from the SDK builders or
 * buildGloamPayment) through the relay. Returns the transaction hash.
 */
export async function relayIntent(intent: GloamIntent, opts: RelayOptions = {}): Promise<Hex> {
  const exec = intent.exec;
  if (!exec) throw new GloamRelayError("This intent has no resolved call to relay.", "no_exec");
  const a = exec.args;
  if (exec.fn === "transfer") {
    const [proof, root, nullifier, commitments] = a as readonly [Hex, Hex, Hex, readonly [Hex, Hex]];
    // `pool` names the vault: a chain that moved to its post-quantum vault still serves its old one for notes there
    return post({ action: "transfer", chainId: intent.chainId, pool: exec.poolAddress, proof, root, nullifier, commitments }, opts);
  }
  if (exec.fn === "unshield") {
    const [proof, root, nullifier, asset, to, amount] = a as readonly [Hex, Hex, Hex, Address, Address, bigint];
    return post({ action: "unshield", chainId: intent.chainId, pool: exec.poolAddress, proof, root, nullifier, asset, to, amount }, opts);
  }
  throw new GloamRelayError(
    `Only private sends and cash outs can be relayed (got ${exec.fn}). Deposits come from your own wallet.`,
    "unsupported"
  );
}

/**
 * Send one note's move from a chain's old vault into its new, post-quantum one
 * (buildVaultMove's or buildVaultMoveFinish's `call`) through the relay, which
 * pays the gas: no wallet is on the transaction. Keep the new note's secret
 * before calling this. Returns the transaction hash.
 */
export async function relayVaultMove(chainId: number, call: VaultMove["call"], opts: RelayOptions = {}): Promise<Hex> {
  const [s, d] = call.args;
  return post(
    {
      action: "move",
      chainId,
      unshieldProof: s.proof,
      root: s.root,
      nullifier: s.nullifier,
      asset: s.asset,
      amount: s.amount,
      newCommitment: d.commitment,
      newAmount: d.amount,
      shieldProof: d.proof,
    },
    opts
  );
}

/**
 * Post an encrypted payment message for a payment that already landed, so the
 * recipient finds it with their Gloam address. `memo` is the ticket bytes.
 */
export async function relayMemo(
  args: { chainId: number; paymentCommitment: Hex; memo: Hex },
  opts: RelayOptions = {}
): Promise<Hex> {
  return post({ action: "memo", ...args }, opts);
}

/**
 * Send a private swap, its refund or its exit (buildSwapIntent's `relay`,
 * buildSwapRefund's or buildSwapExit's) through the relay. Store the swap's
 * recovery record first (sendSwap does it for you). A swap whose deadline is
 * too close is refused here, as the relay would refuse it.
 */
export async function relaySwapCall(call: SwapRelayCall, opts: RelayOptions = {}): Promise<Hex> {
  if (call.action !== "swap" && call.action !== "swapExit") throw new GloamRelayError("Only a swap or a swap exit goes through relaySwapCall.", "unsupported");
  assertSwapSendable(call);
  return post({ ...call.body, action: call.action }, opts);
}
