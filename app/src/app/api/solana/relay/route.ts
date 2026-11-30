import { after, NextResponse } from "next/server";
import { getBase64Decoder, getBase64Encoder, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction } from "@solana/kit";
import { RINGS_RELAY_LOW_LAMPORTS, SOLANA_RINGS_ENABLED, SOLANA_RINGS_NETWORK } from "@/lib/solanaRings/config";
import { RELAY_CALL_TIMEOUT_MS, RINGS_TREE, relayBroadcast, signatureOfWire, sigStatusFrom } from "@/lib/solanaRings/landing";
import { SHIELDED_POOL_PROGRAM, USER_REGISTRY_PROGRAM, checkSponsoredTransaction } from "@/lib/solanaRings/relayPolicy";
import { heliusRpcUrl, rebroadcastRpcUrl, relayerSigner, ringsDepositorRate, ringsRelayAttempt, ringsRelayRate } from "@/lib/solanaRings/server";
import { screenOtherChainAddresses } from "@/lib/screeningServer";
import { ApiError, authApiKey, requireKeyEnv } from "@/lib/partnersApi";
import type { Partner } from "@/lib/partners";
import { attributeRelayedSolana, solanaKeyEnv, solanaRpc } from "@/lib/solanaRings/partnerAttribution";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// the check run, the first send and a few seconds of rebroadcasting (lib/solanaRings/landing relayBroadcast);
// with a partner's key, after() then waits for it to land (at most LANDING_MAX_MS) to count it
export const maxDuration = 200;

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_TX_BYTES = 8 * 1024;

const refuse = (status: number, code: string, message: string) =>
  NextResponse.json({ ok: false, error: { code, message } }, { status, headers: NO_STORE });

/**
 * Gloam's Solana fee sponsor: a private Solana account never holds SOL, so it
 * never needs any from its owner's main wallet. GET says whether the relay is
 * on and names its address (the fee payer the SDK builds against). POST takes a
 * version 1 Privacy Rings transaction the private account has already signed
 * (or the one version 0 shape: a main wallet with no SOL for the fee adding a
 * token, signed by that wallet), checks it against lib/solanaRings/relayPolicy,
 * counts it (a deposit also by its depositor), screens the accounts it names,
 * simulates it, adds the relay's signature as fee payer and sends it, then
 * sends the same signed transaction again every two seconds for a few seconds
 * until Solana has seen it (lib/solanaRings/landing). It answers with the
 * signature and the signed transaction, so the page can keep rebroadcasting it
 * until it is confirmed or its blockhash expires.
 *
 * GET also gives Helius's recommended priority fee price (micro-lamports per
 * compute unit, what its staked connections ask for): the page sets each
 * transaction's fee from it, within the policy's cap, before anyone signs.
 *
 * A partner's app may send its Gloam API key (Authorization: Bearer
 * gloam_live_..., a test key on devnet). A bad key is refused before anything
 * is checked or sent. With a good one, the send goes exactly as without, and
 * once it has landed it is counted to that partner from what the chain shows
 * (lib/solanaRings/partnerAttribution); the answer says
 * attribution: "on_landing".
 */
export async function GET() {
  // The address is public (it is the fee payer on every transaction it sponsors), so
  // it is named even while Solana is off, to fund the relay before switching it on.
  const signer = await relayerSigner();
  const url = heliusRpcUrl();
  let funded = false;
  let priorityMicroLamports: number | null = null;
  if (signer && url) {
    const [bal, fee] = await Promise.all([
      rpc<{ value?: number }>(url, "getBalance", [signer.address, { commitment: "confirmed" }]).catch(() => null),
      // Helius serves the estimate on mainnet only (devnet: "Method not found"); devnet pays the floor
      SOLANA_RINGS_ENABLED && SOLANA_RINGS_NETWORK === "mainnet" ? recommendedPrice(url) : null,
    ]);
    funded = (bal?.result?.value ?? 0) >= RINGS_RELAY_LOW_LAMPORTS;
    priorityMicroLamports = fee;
  }
  return NextResponse.json(
    {
      ok: true,
      on: Boolean(SOLANA_RINGS_ENABLED && signer && url),
      funded,
      relayer: signer?.address ?? null,
      network: SOLANA_RINGS_NETWORK,
      priorityMicroLamports,
    },
    { headers: NO_STORE }
  );
}

async function rpc<T>(url: string, method: string, params: unknown[], timeoutMs = 15_000): Promise<{ result?: T; error?: { message?: string } }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  return (await res.json()) as { result?: T; error?: { message?: string } };
}

/** The accounts Helius prices a Rings transaction by: the pool's tree and the two programs. */
const FEE_ACCOUNTS = [RINGS_TREE, SHIELDED_POOL_PROGRAM, USER_REGISTRY_PROGRAM];
const FEE_FRESH_MS = 15_000;
let feeCache: { at: number; price: number | null } | null = null;

/** Helius's recommended priority fee price, micro-lamports per compute unit, read at most every 15 seconds. Null when it can't be read. */
async function recommendedPrice(url: string): Promise<number | null> {
  if (feeCache && Date.now() - feeCache.at < FEE_FRESH_MS) return feeCache.price;
  let price: number | null = null;
  let why = "";
  try {
    const r = await rpc<{ priorityFeeEstimate?: unknown }>(url, "getPriorityFeeEstimate", [{ accountKeys: FEE_ACCOUNTS, options: { recommended: true } }], 4_000);
    const v = r.result?.priorityFeeEstimate;
    price = typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.ceil(v) : null;
    if (price === null) why = String(r.error?.message ?? "no estimate").slice(0, 160);
  } catch (e) {
    why = e instanceof Error ? e.name : "failed";
  }
  // the page then pays the floor; said once per read, never with the URL (it carries the key)
  if (price === null) console.warn("solana_fee_estimate_unavailable", JSON.stringify({ network: SOLANA_RINGS_NETWORK, why }));
  feeCache = { at: Date.now(), price };
  return price;
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const TOKEN_PROGRAMS = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]); // ggignore: public program ids

/** An account already set up as a token account: owned by a token program, with at least a token account's 165 bytes. */
function isTokenAccount(a: unknown): boolean {
  const acct = a as { owner?: unknown; data?: unknown } | null;
  if (!acct || typeof acct.owner !== "string" || !TOKEN_PROGRAMS.has(acct.owner)) return false;
  const b64 = Array.isArray(acct.data) && typeof acct.data[0] === "string" ? (acct.data[0] as string) : "";
  const bytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
  return bytes >= 165;
}

export async function POST(req: Request) {
  if (!SOLANA_RINGS_ENABLED) return refuse(404, "off", "Solana is not on here.");
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return refuse(403, "forbidden", "Forbidden.");
  const url = heliusRpcUrl();
  const signer = await relayerSigner();
  if (!url || !signer) return refuse(503, "relay_off", "Gloam's Solana relay isn't set up yet.");

  // A partner's key is optional; one that was sent must be good, so a typo never sends uncounted.
  let partner: { partner: Partner; keyId: string } | null = null;
  if (req.headers.get("authorization")) {
    try {
      const auth = await authApiKey(req);
      requireKeyEnv(auth.key, solanaKeyEnv(), SOLANA_RINGS_NETWORK === "devnet" ? "Solana devnet" : "Solana");
      partner = { partner: auth.partner, keyId: auth.key.id };
    } catch (e) {
      if (e instanceof ApiError) return refuse(e.status, e.code, e.message);
      return refuse(503, "relay_unavailable", "Gloam's Solana relay is paused for a moment. Try again shortly.");
    }
  }

  let wire: Uint8Array;
  try {
    const body = (await req.json()) as { tx?: unknown };
    if (typeof body.tx !== "string" || body.tx.length > MAX_TX_BYTES * 2) return refuse(400, "bad_request", "Send { tx: base64 }.");
    wire = new Uint8Array(getBase64Encoder().encode(body.tx));
  } catch {
    return refuse(400, "bad_request", "Send { tx: base64 }.");
  }
  if (wire.length === 0 || wire.length > MAX_TX_BYTES) return refuse(400, "bad_request", "That transaction is too large.");

  const verdict = checkSponsoredTransaction(wire, signer.address);
  if (!verdict.ok) return refuse(422, "not_sponsorable", `Gloam's relay doesn't pay for this: ${verdict.reason}.`);

  // A cheap per-IP count before any Solana read; the daily buckets come after the simulation below.
  const attempt = await ringsRelayAttempt(req);
  if (attempt === "unavailable") return refuse(503, "relay_unavailable", "Gloam's Solana relay is paused for a moment. Try again shortly.");
  if (attempt === "limited") return refuse(429, "rate_limited", "Too many requests. Try again in a little while.");

  // A cash out that creates the recipient's token account costs the relay rent,
  // like a registration does: count it with them. Anything at that address but a
  // token account already set up counts as rent too: lamports sent there first make
  // a bare account, and the token program still takes the rest of the rent from the
  // relay to set it up (30 November sweep).
  let paysRent = verdict.kind === "register";
  if (!paysRent && verdict.ataAccounts.length) {
    try {
      const found = await rpc<{ value?: (unknown | null)[] }>(url, "getMultipleAccounts", [verdict.ataAccounts, { encoding: "base64", commitment: "confirmed" }]);
      const value = found.result?.value;
      if (!Array.isArray(value) || value.length !== verdict.ataAccounts.length) return refuse(502, "upstream_unavailable", "Solana is slow to answer. Try again.");
      paysRent = value.some((a) => !isTokenAccount(a));
    } catch {
      return refuse(502, "upstream_unavailable", "Solana is slow to answer. Try again.");
    }
  }
  if (!(await screenOtherChainAddresses(verdict.accounts))) return refuse(403, "screened", "This transaction can't go through Gloam.");

  let signedBase64: string;
  let signature: string | null;
  try {
    const tx = getTransactionDecoder().decode(wire);
    const signed = getTransactionEncoder().encode((await partiallySignTransaction([signer.keyPair], tx as never)) as never) as Uint8Array;
    signedBase64 = getBase64Decoder().decode(signed);
    signature = signatureOfWire(signed);
  } catch {
    return refuse(400, "bad_request", "That transaction couldn't be signed.");
  }
  if (!signature) return refuse(400, "bad_request", "That transaction couldn't be signed.");

  try {
    const sim = await rpc<{ value?: { err?: unknown; logs?: string[] } }>(
      url,
      "simulateTransaction",
      [signedBase64, { encoding: "base64", sigVerify: true, commitment: "processed" }],
      12_000
    );
    if (sim.error) return refuse(502, "simulate_failed", "Solana didn't accept the check run. Try again.");
    const err = sim.result?.value?.err;
    if (err === "AccountNotFound" || err === "InsufficientFundsForFee" || err === "InsufficientFundsForRent") {
      return refuse(503, "relay_empty", "Gloam's Solana relay is out of SOL for fees. Try again later.");
    }
    if (err) return refuse(422, "would_fail", "This transaction would fail on Solana, so it wasn't sent.");
  } catch {
    return refuse(502, "upstream_unavailable", "Solana is slow to answer. Try again.");
  }

  // Only a transaction that simulated (signatures and proof good) counts against the
  // daily buckets, so ones that could never land can't use up the day for everyone.
  const rate = await ringsRelayRate(req, paysRent ? "rent" : "transact");
  if (rate === "unavailable") return refuse(503, "relay_unavailable", "Gloam's Solana relay is paused for a moment. Try again shortly.");
  if (rate === "limited") return refuse(429, "rate_limited", "Too many requests. Try again in a little while.");
  if (verdict.kind === "deposit") {
    // No rent, so counted as a payment above; and by who deposits, so one wallet can't spread its adds over many IPs.
    const mine = verdict.depositor ? await ringsDepositorRate(verdict.depositor) : "limited";
    if (mine === "unavailable") return refuse(503, "relay_unavailable", "Gloam's Solana relay is paused for a moment. Try again shortly.");
    if (mine === "limited") return refuse(429, "rate_limited", "Too many requests. Try again in a little while.");
  }

  // Sent, then sent again until Solana has seen it (Helius: retries are ours, not the RPC's).
  // The first send goes through Helius; the repeats through a public RPC
  // (rebroadcastRpcUrl), so they never use up Helius's sendTransaction allowance.
  const sig = signature;
  const again = rebroadcastRpcUrl();
  let sends = 0;
  const out = await relayBroadcast({
    send: async () => {
      const to = sends++ === 0 ? url : again;
      const r = await rpc<string>(to, "sendTransaction", [signedBase64, { encoding: "base64", skipPreflight: true, maxRetries: 0 }], RELAY_CALL_TIMEOUT_MS);
      if (typeof r.result !== "string") throw new Error("not taken");
    },
    status: async () => {
      const r = await rpc<{ value?: unknown[] }>(url, "getSignatureStatuses", [[sig], { searchTransactionHistory: false }], RELAY_CALL_TIMEOUT_MS);
      if (!Array.isArray(r.result?.value)) throw new Error("no answer");
      return sigStatusFrom(r.result.value[0] as never);
    },
    sleep,
    now: () => Date.now(),
  });
  if (!out.accepted) return refuse(502, "send_failed", "Solana didn't take it. Try again.");
  if (partner) {
    const counted = { ...partner, signature: sig, signedTx: signedBase64, relay: signer.address };
    // after the answer: wait for it to land, then count what the chain shows
    after(async () => {
      const r = await attributeRelayedSolana(counted, { rpc: solanaRpc(url), rebroadcastRpc: solanaRpc(again) });
      if (!r.recorded && r.reason === "storage_error") console.error("gloam_solana_attribution_failed", sig.slice(0, 12));
    });
  }
  return NextResponse.json({ ok: true, signature: sig, tx: signedBase64, ...(partner ? { attribution: "on_landing" } : {}) }, { headers: NO_STORE });
}
