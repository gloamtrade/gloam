/**
 * Server-side checking of Gloam proofs. Used by POST /api/v1/proofs/verify
 * (app/api/v1/_lib/verify) and by the hosted MCP server's gloam_verify_proof
 * (lib/mcpRemote). Server only.
 *
 * Formats: gloamfunds1 (proof of funds), gloampay1 (proof of payment),
 * gloamroll1 (payroll total), gloambal1 (exact balance) and gloamdisc1 (the
 * older balance disclosure).
 *
 * This runs the checks the /verify page runs (lib/proofs), with the snark step
 * swapped for the server's own bundled keys (the page loads its keys with a
 * relative fetch, which only works in a browser):
 *  - funds, payment and exact balance proofs go through checkHolderProof;
 *  - payroll totals go through checkPayrollProof;
 *  - balance disclosures (gloamdisc1) are never ok. They reuse the deposit
 *    statement, and every deposit publishes a valid proof of it on chain, so
 *    anyone can make one for anyone's deposit. The result says so plainly.
 * Size and format checks and the snark come before any chain read.
 *
 * Checking keys are the same files as /public/circuits, bundled at build time
 * (scripts/selftest-partners.mts checks them against the pinned hashes).
 */
import { LEGACY_DISCLOSURE, decodeDisclosure } from "@/lib/disclosure";
import { decodeProof, isGloamProof, type AnyProof, type VerifyResult } from "@/lib/proofs";
import { clientFor, networkForChain, payrollLookups } from "@/lib/proofs/chain";
import { checkPayrollProof } from "@/lib/proofs/payrollCheck";
import { displayLabel } from "@/lib/proofs/label";
import { checkHolderProof } from "@/lib/proofs/verify";
import fundsVkey from "../../public/circuits/funds_vkey.json";
import receiptVkey from "../../public/circuits/receipt_vkey.json";
import payrollVkey from "../../public/circuits/payroll_total_vkey.json";
import shieldVkey from "../../public/circuits/shield_vkey.json";
import fundsVkeyFinal from "../../public/circuits/final/funds_vkey.json";
import receiptVkeyFinal from "../../public/circuits/final/receipt_vkey.json";
import payrollVkeyFinal from "../../public/circuits/final/payroll_total_vkey.json";
import { ceremonyForChain, networkName } from "@/lib/networks";

/** Checking keys by key set: a proof is checked with its own network's (dev on testnet, final on mainnet). */
const VKEYS = {
  dev: { funds: fundsVkey, receipt: receiptVkey, payroll: payrollVkey },
  production: { funds: fundsVkeyFinal, receipt: receiptVkeyFinal, payroll: payrollVkeyFinal },
} as const;

/**
 * Input that is not a proof at all (empty, damaged, too large). Callers map it
 * to their own error shape: the v1 API turns it into an ApiError with the same
 * status and code.
 */
export class ProofInputError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message);
    this.name = "ProofInputError";
  }
}

export const SNARK_CHECK = "The proof checks out";

/**
 * Longest proof text taken. The largest real proof, a payroll total of 256
 * payments in 8 parts, is about 95 KB as text.
 */
export const MAX_PROOF_TEXT = 160_000;


export type ProofFormat = "gloamfunds1" | "gloampay1" | "gloamroll1" | "gloambal1" | "gloamdisc1";

export type ApiVerifyResult = {
  format: ProofFormat;
  kind: "funds" | "payment" | "payroll" | "balance";
  ok: boolean;
  expired: boolean;
  checks: VerifyResult["checks"];
  /** Unix seconds the payment landed (proof of payment), when found. */
  paidAt: number | null;
  /** Unix seconds of the first and last payroll payment, when all were found. */
  paidBetween: [number, number] | null;
  /** The proof's plain fields, as the holder shared them. */
  claims: Record<string, unknown>;
  /**
   * The network the proof names, when Gloam runs on it; null otherwise.
   * `testnet` is true for a proof made with test funds: Base Sepolia uses the
   * mainnet keys, so its proofs pass every check, and only this tells them apart.
   */
  network: ProofNetwork | null;
  /**
   * Whether the backing notes were unspent when this check ran: true or false
   * for a proof of funds, null for the kinds that can't show it (an exact
   * balance or a payment shows the note was made, not that it is unspent; a
   * payroll total shows what was paid). Any proof is a snapshot, never a hold:
   * the holder can spend the money after any check.
   */
  unspent: boolean | null;
  /** When this check ran (ISO 8601). */
  checkedAt: string;
  /**
   * Always false: a passing check is never settlement, as with the SDK's x402
   * verify (GLOAM_NOT_FINAL). A payment is only the payee's once they secure it
   * in their own balance; until then the sender, who made its secret, can still
   * move it back. Money is only final once it is in your own Gloam balance.
   */
  final: false;
  /** Why this result is not settlement, in a sentence, for this kind of proof (FINALITY). */
  finality: string;
};

/**
 * What each kind of proof can't promise, returned as `finality` on every result.
 * A payment or payroll payout stays open to its sender until the payee secures
 * it; a balance or funds can be spent by the holder right after the check.
 */
export const FINALITY: Record<ApiVerifyResult["kind"], string> = {
  payment: "Not settlement. Until the payee secures this payment in their own balance, the sender can still move it back.",
  payroll: "Not settlement. Until each payee secures their payment in their own balance, the sender can still move it back.",
  balance:
    "Not a hold. The holder can spend this balance at any time, and if it came in as a payment, the sender can still move it back until it is secured.",
  funds: "Not a hold. The holder can spend these funds right after this check.",
};

/** Options for a check: `expectVerifier` fails a proof made for any other reader. */
export type VerifyOptions = { expectVerifier?: unknown };

export type ProofNetwork = { chainId: number; key: string; name: string; testnet: boolean };

function proofNetwork(chainId: unknown): ProofNetwork | null {
  const net = networkForChain(Number(chainId));
  return net ? { chainId: net.chainId, key: net.key, name: networkName(net), testnet: net.testnet } : null;
}

type Snarkjs = typeof import("snarkjs") & {
  curves?: { getCurveFromName(name: string, opts?: { singleThread?: boolean }): Promise<unknown> };
};

/**
 * snarkjs with a single-threaded curve. groth16.verify reuses a curve cached
 * on globalThis; seeding it single-threaded keeps a serverless function from
 * spawning worker threads it never cleans up.
 */
async function snark(): Promise<Snarkjs> {
  const snarkjs = (await import("snarkjs")) as Snarkjs;
  const g = globalThis as { curve_bn128?: unknown };
  if (!g.curve_bn128 && snarkjs.curves) {
    g.curve_bn128 = await snarkjs.curves.getCurveFromName("bn128", { singleThread: true });
  }
  return snarkjs;
}

export async function groth16Verify(vkey: unknown, signals: unknown, proof: unknown): Promise<boolean> {
  if (!Array.isArray(signals) || !signals.every((s) => typeof s === "string" && /^\d{1,78}$/.test(s))) return false;
  if (!proof || typeof proof !== "object") return false;
  try {
    return await (await snark()).groth16.verify(vkey, signals as string[], proof);
  } catch {
    return false;
  }
}

function when(unix: number): string {
  return new Date(unix * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
}

/*
 * A proof's fields are text its holder chose, passing or not, and the claims
 * reach people and agents (/api/v1/proofs/verify, the hosted MCP's
 * gloam_verify_proof) as the proof's own words. So each comes back only in its
 * shape, else null, and the reader's label as the checks show it.
 */
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
/** A field element or a whole number: 0x hex up to 32 bytes, or decimal. */
const FIELD = /^(0x[0-9a-fA-F]{1,64}|\d{1,78})$/;
const WHOLE = /^\d{1,78}$/;
const shaped = (v: unknown, re: RegExp): string | null => (typeof v === "string" && re.test(v) ? v : null);

function claimsOf(p: AnyProof): Record<string, unknown> {
  const base = { chainId: p.chainId, pool: shaped(p.pool, ADDRESS), verifier: displayLabel(p.verifier), expiresAt: p.expiresAt, asset: shaped(p.asset, ADDRESS) };
  // the nullifiers are public in the proof already; returned so two readers can see the same notes back two proofs
  if (p.kind === "funds") return { ...base, threshold: shaped(p.threshold, WHOLE), nullifiers: p.nullifiers.map((n) => shaped(n, FIELD)) };
  if (p.kind === "payment") {
    return { ...base, amount: shaped(p.amount, WHOLE), minAmount: shaped(p.minAmount, WHOLE), commitment: shaped(p.commitment, FIELD), txHash: shaped(p.txHash, HASH) };
  }
  if (p.kind === "balance") return { ...base, amount: shaped(p.amount, WHOLE), commitment: shaped(p.commitment, FIELD) };
  return { ...base, total: shaped(p.total, WHOLE), count: p.count };
}

const FORMAT: Record<AnyProof["kind"], ProofFormat> = {
  funds: "gloamfunds1",
  payment: "gloampay1",
  payroll: "gloamroll1",
  balance: "gloambal1",
};

async function verifyPayrollServer(p: Extract<AnyProof, { kind: "payroll" }>): Promise<VerifyResult> {
  const net = networkForChain(p.chainId);
  const official = Boolean(net?.pool && typeof p.pool === "string" && net.pool.toLowerCase() === p.pool.toLowerCase());
  // one check's lookups share its reads and its limit (PAYROLL_MAX_READS)
  const lookups = official && net ? payrollLookups(clientFor(net), net, net.pool!) : null;
  return checkPayrollProof(p, {
    verifySnark: (part) => groth16Verify(VKEYS[ceremonyForChain(p.chainId)].payroll, part.publicSignals, part.proof),
    vault: official && net ? { label: networkName(net) } : null,
    findPayments: lookups ? lookups.find : async (pays) => pays.map(() => undefined),
    blockTime: lookups?.blockTime,
    now: Math.floor(Date.now() / 1000),
    when,
  });
}

async function verifyHolderServer(p: Extract<AnyProof, { kind: "funds" | "payment" | "balance" }>): Promise<VerifyResult> {
  return checkHolderProof(p, {
    verifySnark: (circuit, signals, proof, chainId) => groth16Verify(VKEYS[ceremonyForChain(chainId)][circuit], signals, proof),
    when,
  });
}

/**
 * gloamdisc1: the shield statement [commitment, amount, asset]. Every deposit
 * puts a valid proof of exactly that in public calldata, so a copy proves
 * nothing about who holds the note. The snark and the vault are still checked
 * so a broken one reads as broken, then the verdict is "can't confirm".
 */
async function verifyDisclosureServer(text: string): Promise<ApiVerifyResult> {
  let d: ReturnType<typeof decodeDisclosure>;
  try {
    d = decodeDisclosure(text);
  } catch {
    throw new ProofInputError(400, "invalid_proof", "That is not a Gloam proof.");
  }
  const checks: VerifyResult["checks"] = [];
  const valid = await groth16Verify(shieldVkey, [d.commitment, d.amount, d.asset].map(String), d.proof);
  checks.push({
    label: SNARK_CHECK,
    state: valid ? "pass" : "fail",
    detail: valid ? "Verified with Gloam's zero-knowledge checking key." : "The proof did not verify.",
  });
  const net = networkForChain(Number(d.chainId));
  const official = Boolean(net?.pool && typeof d.pool === "string" && net.pool.toLowerCase() === d.pool.toLowerCase());
  checks.push({
    label: official ? `Made on Gloam's vault on ${networkName(net!)}` : "Made on Gloam's vault",
    state: official ? "pass" : "fail",
    detail: official ? undefined : "The vault address is not Gloam's current vault, so its balance cannot be trusted.",
  });
  checks.push({ label: "Shows who holds it", state: "fail", detail: LEGACY_DISCLOSURE });
  return {
    format: "gloamdisc1",
    kind: "balance",
    ok: false,
    expired: false,
    checks,
    paidAt: null,
    paidBetween: null,
    claims: { chainId: Number.isSafeInteger(d.chainId) ? d.chainId : null, pool: shaped(d.pool, ADDRESS), asset: shaped(d.asset, FIELD), amount: shaped(d.amount, WHOLE), commitment: shaped(d.commitment, FIELD) },
    network: proofNetwork(d.chainId),
    unspent: null,
    checkedAt: new Date().toISOString(),
    final: false,
    finality: FINALITY.balance,
  };
}

/** Whether the backing notes were unspent at this check (proof of funds only). */
function unspentOf(kind: AnyProof["kind"], checks: VerifyResult["checks"]): boolean | null {
  if (kind !== "funds") return null;
  const c = checks.find((x) => x.label === "Balance is still unspent");
  return c?.state === "pass" ? true : c?.state === "fail" ? false : null;
}

/** The reader a caller expects, or null; a value that isn't a short string is refused. */
function expectedVerifier(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.trim().length === 0 || v.length > 200) {
    throw new ProofInputError(400, "invalid_expect_verifier", "expectVerifier is the reader name you expect, as text up to 200 characters.");
  }
  return v.trim();
}

/** Checks any Gloam proof text. Malformed input throws a ProofInputError (400 or 413). */
export async function verifyProofText(raw: unknown, opts: VerifyOptions = {}): Promise<ApiVerifyResult> {
  const expect = expectedVerifier(opts.expectVerifier);
  if (typeof raw !== "string" || !raw.trim()) {
    throw new ProofInputError(400, "invalid_proof", 'Send the proof text as { "proof": "gloamfunds1:..." }.');
  }
  if (raw.length > MAX_PROOF_TEXT) throw new ProofInputError(413, "too_large", "That proof is too large.");
  const text = raw.trim();
  if (!isGloamProof(text)) return verifyDisclosureServer(text);

  let p: AnyProof;
  try {
    p = decodeProof(text);
  } catch (e) {
    throw new ProofInputError(400, "invalid_proof", e instanceof Error ? e.message : "That is not a Gloam proof.");
  }
  const r = p.kind === "payroll" ? await verifyPayrollServer(p) : await verifyHolderServer(p);
  const checks = [...r.checks];
  let ok = r.ok;
  if (expect !== null) {
    const same = typeof p.verifier === "string" && p.verifier.trim() === expect;
    checks.push({
      label: `Made for you ("${expect}")`,
      state: same ? "pass" : "fail",
      detail: same ? undefined : "It was made for another reader. Ask the holder for a proof made for you.",
    });
    ok = ok && same;
  }
  return {
    format: FORMAT[p.kind],
    kind: p.kind,
    ok,
    expired: r.expired,
    checks,
    paidAt: r.paidAt ?? null,
    paidBetween: r.paidBetween ?? null,
    claims: claimsOf(p),
    network: proofNetwork(p.chainId),
    unspent: unspentOf(p.kind, r.checks),
    checkedAt: new Date().toISOString(),
    final: false,
    finality: FINALITY[p.kind],
  };
}
