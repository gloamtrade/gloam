/**
 * @gloamtrade/sdk/solana: Gloam on Solana for apps and agents, in Node and in
 * browsers. The same private account as the Gloam app: one signature from the
 * main wallet opens it (solanaInfo.ts has the derivation), and it lives on
 * Helius Solana Privacy Rings (the permissionless Default Ring).
 *
 * What it hides, said plainly: the asset and the amount of a private payment.
 * The two private accounts a payment moves between are public, adding money
 * shows the main wallet it came from, a cash out shows its destination, asset
 * and amount, and proofs are made by Helius's prover. It never hides who paid
 * whom.
 *
 * Every call goes to Gloam's endpoints (https://www.gloam.trade/api/solana/*,
 * or `baseUrl`): a Solana RPC and the Rings indexer and prover behind Gloam's
 * Helius key, and Gloam's relay, which pays the fees of registering, paying and
 * cashing out, so the private account never holds SOL. Adding money is the one
 * transaction the main wallet pays for. Gloam's endpoints answer servers and
 * gloam.trade's own pages; a page on another site gets a refusal (pass the
 * `baseUrl` of your own server that forwards to Gloam's).
 *
 * Needs @heliuslabs/spr (0.9.0-alpha) and @solana/kit next to this package.
 *
 *   const wallet = await solanaKeypairWallet(secretKeyBytes);
 *   const account = await openSolanaAccount({ wallet });
 *   await registerSolanaAccount(account);                 // once, so it can be paid
 *   await solanaBalances(account);                         // { sol, usdc, usdt, zec } in base units
 *   await addToSolanaPrivate(account, { asset: "usdc", amount: 5_000_000n });
 *   await paySolanaPrivately(account, { to, asset: "usdc", amount: 1_000_000n });
 *   await cashOutSolana(account, { to: wallet.address, asset: "usdc", amount: 1_000_000n });
 */
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes,
  createTransactionMessage,
  decompileTransactionConfig,
  decompileTransactionMessage,
  getBase64Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionConfigMask,
  getTransactionConfigValues,
  getTransactionDecoder,
  getTransactionEncoder,
  partiallySignTransaction,
  partiallySignTransactionMessageWithSigners,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signBytes,
  type Address,
  type Instruction,
  type Transaction,
} from "@solana/kit";
import type { LocalKeys, ShieldedKeypair, Wallet } from "@heliuslabs/spr";
import type { SprClient } from "@heliuslabs/spr/client";
import {
  GLOAM_SOLANA_BASE_URL,
  SOLANA_ASSETS,
  SOLANA_MAINNET_CHAIN_ID,
  SOLANA_RINGS_SOL_MINT,
  base58Decode,
  base58Encode,
  isPlainSolanaSignature,
  isSolanaAddress,
  solanaAccountMessage,
  solanaAccountSeed,
  solanaAsset,
  solanaEndpoints,
  type SolanaAsset,
  type SolanaNetworkKey,
} from "./solanaInfo.js";

export * from "./solanaInfo.js";

// Public Solana program ids (Compute Budget, SPL Token, Token-2022), not secrets.
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111" as Address;
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address; // ggignore
/** The least priority fee the relay pays on a transaction it sponsors, in lamports. */
export const SOLANA_RELAYED_PRIORITY_FEE = 10_000n;
/** The most priority fee the relay pays on one transaction, in lamports (its policy refuses more). */
export const SOLANA_RELAY_MAX_PRIORITY_FEE = 50_000n;
/** The least compute unit price on an add, which the main wallet pays for, in micro-lamports. */
const ADD_CU_PRICE = 20_000n;
/** The most compute unit price an add offers, in micro-lamports (at 200,000 units: 0.0002 SOL). */
const ADD_CU_PRICE_MAX = 1_000_000n;
/** Headroom over Helius's recommended price, as its own sendSmartTransaction adds. */
const FEE_HEADROOM_PERCENT = 120n;
const LAMPORTS_PER_SIGNATURE = 5_000n;
/** How long a send waits for Solana by default. A blockhash lasts about 60 to 90 seconds, so this nearly always ends landed or dropped. */
export const SOLANA_DEFAULT_TIMEOUT_MS = 120_000;
const POLL_MS = 2_000;
/** How often the same signed transaction goes out again while it is unconfirmed (Helius: about every 2 seconds). */
const REBROADCAST_MS = 2_000;
/** How often the blockhash is checked while waiting. */
const BLOCKHASH_CHECK_MS = 4_000;
/** Unseen reads after the blockhash expired before a send counts as dropped. */
const DROP_CHECKS = 3;
/** Longest one read may take in a wait before it counts as no answer. */
const CALL_TIMEOUT_MS = 10_000;

// ------------------------------------------------------------------ the main wallet

/**
 * The main wallet: an agent's keypair, or any wallet that signs a message and
 * a transaction. It opens the private account (one message signature) and
 * pays for adding money. It is never asked to sign anything else.
 */
export interface SolanaMainWallet {
  /** The wallet's Solana address (base58). */
  address: string;
  /** The plain Ed25519 signature (64 bytes) over `message`, no prefix or envelope. */
  signMessage(message: Uint8Array): Promise<Uint8Array>;
  /** Sign a serialized transaction (wire bytes) and return it signed, other signatures kept. */
  signTransaction(wire: Uint8Array): Promise<Uint8Array>;
}

/**
 * A main wallet from a Solana keypair: 64 bytes (a Solana CLI keypair file's
 * numbers: secret then public key), its base58 text, or a 32-byte seed. The
 * key stays in this object; it is never logged or sent anywhere.
 */
export async function solanaKeypairWallet(secret: Uint8Array | readonly number[] | string): Promise<SolanaMainWallet> {
  const bytes = solanaSecretKeyBytes(secret);
  try {
    const signer = bytes.length === 64 ? await createKeyPairSignerFromBytes(bytes) : await createKeyPairSignerFromPrivateKeyBytes(bytes);
    return {
      address: signer.address,
      signMessage: async (message) => new Uint8Array(await signBytes(signer.keyPair.privateKey, message)),
      signTransaction: async (wire) => {
        const tx = getTransactionDecoder().decode(wire);
        const signed = await partiallySignTransaction([signer.keyPair], tx as never);
        return new Uint8Array(getTransactionEncoder().encode(signed as never));
      },
    };
  } finally {
    bytes.fill(0);
  }
}

/**
 * A Solana secret key's bytes from a JSON array of 64 numbers, a 64-byte
 * base58 string, or bytes (64, or a 32-byte seed). Throws without echoing it.
 */
export function solanaSecretKeyBytes(secret: Uint8Array | readonly number[] | string): Uint8Array {
  let bytes: Uint8Array;
  if (typeof secret === "string") {
    const v = secret.trim();
    try {
      if (v.startsWith("[")) {
        const arr = JSON.parse(v) as unknown;
        if (!Array.isArray(arr) || !arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) throw new Error();
        bytes = Uint8Array.from(arr as number[]);
      } else {
        bytes = base58Decode(v);
      }
    } catch {
      throw new Error("That is not a Solana secret key (a JSON array of 64 numbers, or base58).");
    }
  } else {
    bytes = Uint8Array.from(secret);
  }
  if (bytes.length !== 64 && bytes.length !== 32) {
    bytes.fill(0);
    throw new Error("A Solana secret key is 64 bytes (or a 32-byte seed).");
  }
  return bytes;
}

// ------------------------------------------------------------------ endpoints and the relay

export interface SolanaOptions {
  /** "mainnet" (default) or "devnet". It must match what `baseUrl` serves. */
  network?: SolanaNetworkKey;
  /** Where Gloam's Solana endpoints are: https://www.gloam.trade by default. */
  baseUrl?: string;
  /** Custom fetch (tests, edge runtimes). */
  fetch?: typeof fetch;
  /**
   * Your Gloam partner API key (gloam_live_... on mainnet, gloam_test_... on
   * devnet), from https://gloam.trade/partners. With it, what your app does
   * here counts to your partner account: a payment or cash out through the
   * relay once it lands, an add once it lands and is reported. It goes only to
   * Gloam's relay and API, never on chain. Keep it on your server.
   */
  apiKey?: string;
}

/** Gloam's number for Solana devnet in partner records (it has no chain id); mainnet is SOLANA_MAINNET_CHAIN_ID. */
export const SOLANA_DEVNET_PARTNER_CHAIN_ID = 0x534f4c44;

/** How a send was counted to your partner account: null when no apiKey was given. */
export type SolanaAttribution =
  /** Counted (an add, reported once it landed). */
  | "counted"
  /** The relay counts it once it lands, from what the chain shows. */
  | "on_landing"
  /** Not counted: already counted, too old, or the API refused (see the partner dashboard). */
  | "not_counted"
  | null;

function apiKeyOf(opts: SolanaOptions): string | null {
  const k = opts.apiKey?.trim();
  if (!k) return null;
  if (!/^gloam_(live|test)_[A-Za-z0-9_-]+$/.test(k)) throw new Error("apiKey must be a Gloam API key (gloam_live_... or gloam_test_...).");
  return k;
}

export interface SolanaRelayStatus {
  /** The relay is set up on this network. */
  on: boolean;
  /** It holds enough SOL to pay fees. */
  funded: boolean;
  /** Its address: the fee payer on every transaction it sponsors. */
  relayer: string | null;
  network: SolanaNetworkKey;
  /**
   * Helius's recommended priority fee price right now, micro-lamports per
   * compute unit (null on devnet, or when it can't be read). Every send here
   * sets its fee from it: solanaPriorityFeeFor.
   */
  priorityMicroLamports: number | null;
}

/** The relay refused, or its answer was lost. `maybeSent`: check the chain (solanaTxStatus) before sending those funds again. */
export class SolanaRelayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly maybeSent: boolean,
    /** What tells later whether it landed, when it may have been sent. */
    readonly pending?: { signature?: string; blockhash: string }
  ) {
    super(message);
    this.name = "SolanaRelayError";
  }
}

/** Relay refusals that come before it sends anything (app/api/solana/relay). */
const RELAY_NOT_SENT: ReadonlySet<string> = new Set(["relay_off", "relay_unavailable", "relay_empty", "simulate_failed"]);

/** Whether Gloam's Solana relay is on and funded, and its fee-payer address. */
export async function solanaRelayStatus(opts: SolanaOptions = {}): Promise<SolanaRelayStatus> {
  const f = opts.fetch ?? fetch;
  const network = opts.network ?? "mainnet";
  try {
    const res = await f(solanaEndpoints(opts.baseUrl).relay, { method: "GET", cache: "no-store" } as RequestInit);
    const json = (await res.json()) as Partial<SolanaRelayStatus>;
    const price = json.priorityMicroLamports;
    return {
      on: Boolean(json.on && json.relayer),
      funded: Boolean(json.funded),
      relayer: json.relayer ?? null,
      network: json.network ?? network,
      priorityMicroLamports: typeof price === "number" && Number.isFinite(price) && price >= 0 ? price : null,
    };
  } catch {
    return { on: false, funded: false, relayer: null, network, priorityMicroLamports: null };
  }
}

// ------------------------------------------------------------------ fees

/** A transaction's Solana fee, in lamports (1 SOL = 1,000,000,000). */
export interface SolanaFee {
  /** 5,000 lamports for each signature. */
  baseLamports: bigint;
  /** The priority fee: what gets it picked up when Solana is busy. */
  priorityLamports: bigint;
  totalLamports: bigint;
}

/** A send's fee and who paid it: Gloam's relay (register, pay, cash out) or the main wallet (an add). */
export interface SolanaPaidFee extends SolanaFee {
  paidBy: "relay" | "wallet";
}

/**
 * The priority fee the relay sets on a transaction of `computeUnits`, in
 * lamports: Helius's recommended price (solanaRelayStatus().priorityMicroLamports)
 * plus 20%, never below SOLANA_RELAYED_PRIORITY_FEE, never over the relay's
 * cap (SOLANA_RELAY_MAX_PRIORITY_FEE).
 */
export function solanaPriorityFeeFor(microLamportsPerCu: number | null | undefined, computeUnits: number, cap: bigint = SOLANA_RELAY_MAX_PRIORITY_FEE): bigint {
  let fee = SOLANA_RELAYED_PRIORITY_FEE;
  if (typeof microLamportsPerCu === "number" && Number.isFinite(microLamportsPerCu) && microLamportsPerCu > 0 && computeUnits > 0) {
    const micro = (BigInt(Math.ceil(microLamportsPerCu)) * BigInt(Math.floor(computeUnits)) * FEE_HEADROOM_PERCENT) / 100n;
    const lamports = (micro + 999_999n) / 1_000_000n;
    if (lamports > fee) fee = lamports;
  }
  return fee > cap ? cap : fee;
}

/** The compute unit price an add offers (micro-lamports): Helius's price plus 20%, within the add's floor and cap. */
function addUnitPrice(microLamportsPerCu: number | null | undefined): bigint {
  if (typeof microLamportsPerCu !== "number" || !Number.isFinite(microLamportsPerCu) || microLamportsPerCu <= 0) return ADD_CU_PRICE;
  const price = (BigInt(Math.ceil(microLamportsPerCu)) * FEE_HEADROOM_PERCENT) / 100n;
  return price < ADD_CU_PRICE ? ADD_CU_PRICE : price > ADD_CU_PRICE_MAX ? ADD_CU_PRICE_MAX : price;
}

/**
 * The fee a serialized transaction (signed or not) pays: 5,000 lamports a
 * signature plus its priority fee. Version 1 carries its priority fee in its
 * header; version 0 and legacy as a ComputeBudget unit price times its unit
 * limit (priced at 1,400,000 units when it sets none). Null when the bytes
 * aren't a transaction.
 */
export function solanaTxFee(wire: Uint8Array): SolanaFee | null {
  try {
    const compiled = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(wire).messageBytes) as unknown as {
      version: unknown;
      header: { numSignerAccounts: number };
      configMask?: number;
      configValues?: never;
      staticAccounts: readonly string[];
      instructions: readonly { programAddressIndex: number; data?: Uint8Array }[];
    };
    const baseLamports = BigInt(compiled.header.numSignerAccounts) * LAMPORTS_PER_SIGNATURE;
    let priorityLamports: bigint;
    if (compiled.version === 1) {
      const config = compiled.configMask === undefined ? {} : decompileTransactionConfig(compiled.configMask, compiled.configValues!);
      priorityLamports = BigInt((config as { priorityFeeLamports?: bigint | number }).priorityFeeLamports ?? 0n);
    } else {
      let units: bigint | null = null;
      let price = 0n;
      for (const ix of compiled.instructions) {
        const d = ix.data;
        if (compiled.staticAccounts[ix.programAddressIndex] !== COMPUTE_BUDGET || !d) continue;
        const value = (bytes: Uint8Array) => bytes.reduceRight((v, b) => (v << 8n) | BigInt(b), 0n);
        if (d[0] === 2 && d.length === 5) units = value(d.subarray(1));
        if (d[0] === 3 && d.length === 9) price = value(d.subarray(1));
      }
      priorityLamports = (price * (units ?? 1_400_000n) + 999_999n) / 1_000_000n;
    }
    return { baseLamports, priorityLamports, totalLamports: baseLamports + priorityLamports };
  } catch {
    return null;
  }
}

/** A version 1 transaction's compute unit limit (its header config), or null. */
function computeUnitsOf(messageBytes: Transaction["messageBytes"]): number | null {
  const compiled = getCompiledTransactionMessageDecoder().decode(messageBytes) as unknown as { version: unknown; configMask?: number; configValues?: never };
  if (compiled.version !== 1 || compiled.configMask === undefined) return null;
  return decompileTransactionConfig(compiled.configMask, compiled.configValues!).computeUnitLimit ?? null;
}

/** `tx` (version 1, nobody signed yet) with its priority fee set to `fee`. Only the header's config changes. */
function withPriorityFee(tx: Transaction, fee: bigint): Transaction {
  if (Object.values(tx.signatures).some((sig) => sig && (sig as Uint8Array).some((b) => b !== 0))) throw new Error("The priority fee is set before anyone signs.");
  const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as { version: unknown; configMask: number; configValues: never };
  if (compiled.version !== 1) return tx;
  const config = { ...decompileTransactionConfig(compiled.configMask, compiled.configValues), priorityFeeLamports: fee };
  const messageBytes = getCompiledTransactionMessageEncoder().encode({
    ...(compiled as object),
    configMask: getTransactionConfigMask(config as never),
    configValues: getTransactionConfigValues(config as never),
  } as never);
  return { ...tx, messageBytes } as Transaction;
}

/** The body Gloam's relay takes: the transaction the private account signed, base64, relay's signature slot empty. */
export function solanaRelayRequest(wire: Uint8Array): { tx: string } {
  return { tx: getBase64Decoder().decode(wire) };
}

/** Hand a signed transaction to Gloam's relay: its signature, and the transaction as the relay signed it (base64), to rebroadcast while waiting. */
async function relaySend(opts: SolanaOptions, wire: Uint8Array, blockhash: string): Promise<{ signature: string; signedTx: string | null; attribution: SolanaAttribution }> {
  const f = opts.fetch ?? fetch;
  const key = apiKeyOf(opts);
  let res: Response;
  try {
    res = await f(solanaEndpoints(opts.baseUrl).relay, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(solanaRelayRequest(wire)),
    });
  } catch {
    throw new SolanaRelayError("Gloam's relay didn't answer. Check the transaction's status before sending again.", 0, "network", true, { blockhash });
  }
  const json = (await res.json().catch(() => null)) as { ok?: boolean; signature?: string; tx?: unknown; attribution?: unknown; error?: { code?: string; message?: string } } | null;
  if (!json?.ok || !json.signature) {
    const code = json?.error?.code ?? "unknown";
    // 4xx and the 5xx codes above come before the send; any other 5xx (or a reply that isn't the relay's) may come after it.
    const maybeSent = res.ok || (res.status >= 500 && !RELAY_NOT_SENT.has(code));
    throw new SolanaRelayError(json?.error?.message ?? `Gloam's relay didn't take it (${res.status}).`, res.status, code, maybeSent, maybeSent ? { blockhash } : undefined);
  }
  return {
    signature: json.signature,
    signedTx: typeof json.tx === "string" && json.tx.length > 0 ? json.tx : null,
    attribution: key ? (json.attribution === "on_landing" ? "on_landing" : "not_counted") : null,
  };
}

/**
 * Report an add that landed to Gloam's partner API (POST /api/v1/deposits), so
 * it counts to the key's partner account. Never throws: an add that isn't
 * counted is still an add.
 */
async function reportAdd(opts: SolanaOptions, signature: string): Promise<SolanaAttribution> {
  const key = apiKeyOf(opts);
  if (!key) return null;
  const f = opts.fetch ?? fetch;
  // the www host: a redirect to another host would drop the Authorization header
  const base = (opts.baseUrl ?? GLOAM_SOLANA_BASE_URL).replace(/\/+$/, "");
  const chainId = (opts.network ?? "mainnet") === "devnet" ? SOLANA_DEVNET_PARTNER_CHAIN_ID : SOLANA_MAINNET_CHAIN_ID;
  try {
    const res = await f(`${base}/api/v1/deposits`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ chainId, txHash: signature }),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    return json?.ok === true ? "counted" : "not_counted";
  } catch {
    return "not_counted";
  }
}

/** A Solana RPC call that came back without a result: its JSON-RPC error code (null when there was none) and HTTP status. */
export class SolanaRpcError extends Error {
  constructor(
    message: string,
    readonly method: string,
    readonly code: number | null,
    readonly httpStatus: number
  ) {
    super(message);
    this.name = "SolanaRpcError";
  }
}

async function rpc<T>(opts: SolanaOptions, method: string, params: unknown[], timeoutMs?: number): Promise<T> {
  const f = opts.fetch ?? fetch;
  const res = await f(solanaEndpoints(opts.baseUrl).rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    ...(timeoutMs && typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
  const json = (await res.json().catch(() => null)) as { result?: T; error?: { code?: unknown; message?: string } } | null;
  if (!json || json.error || json.result === undefined) {
    const code = typeof json?.error?.code === "number" ? json.error.code : null;
    throw new SolanaRpcError(`Solana RPC ${method} failed: ${json?.error?.message ?? `HTTP ${res.status}`}`, method, code, res.status);
  }
  return json.result;
}

/**
 * sendTransaction answers that prove the transaction was not sent: a failed
 * preflight (-32002), a bad signature (-32003), a node behind or a rate limit
 * (-32005), a call refused as malformed or not allowed (-32600, -32601, -32602,
 * -32700). Anything else (a lost connection, an answer that isn't JSON-RPC,
 * Gloam's RPC proxy losing its upstream call: -32603, HTTP 502) can come after
 * Solana took it.
 */
const SEND_REFUSED_CODES: ReadonlySet<number> = new Set([-32002, -32003, -32005, -32600, -32601, -32602, -32700]);

// ------------------------------------------------------------------ transaction status

export type SolanaTxState =
  /** Confirmed on Solana. */
  | { state: "landed"; signature: string; slot: bigint }
  /** Landed and failed: nothing moved. Safe to send again. */
  | { state: "failed"; signature: string; error: unknown }
  /** Its blockhash expired and Solana never saw it: it can never land. Safe to send again. */
  | { state: "dropped"; signature: string }
  /** Not settled yet: ask again (it settles within about 90 seconds of being built). */
  | { state: "pending"; signature: string };

/**
 * Where a sent transaction stands, read once. With its `blockhash` (every send
 * here returns it) a transaction Solana never saw counts as dropped once that
 * blockhash expires; without it, it stays pending.
 */
export async function solanaTxStatus(input: { signature: string; blockhash?: string }, opts: SolanaOptions = {}): Promise<SolanaTxState> {
  const read = async () => {
    const st = await rpc<{ value: ({ err: unknown; confirmationStatus?: string | null; slot: number } | null)[] }>(opts, "getSignatureStatuses", [
      [input.signature],
      { searchTransactionHistory: true },
    ]);
    return st.value?.[0] ?? null;
  };
  const decide = (v: NonNullable<Awaited<ReturnType<typeof read>>>): SolanaTxState | null => {
    if (v.err) return { state: "failed", signature: input.signature, error: v.err };
    if (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized") return { state: "landed", signature: input.signature, slot: BigInt(v.slot) };
    return null;
  };
  const v = await read();
  if (v) return decide(v) ?? { state: "pending", signature: input.signature };
  if (!input.blockhash) return { state: "pending", signature: input.signature };
  const valid = await rpc<{ value: boolean }>(opts, "isBlockhashValid", [input.blockhash, { commitment: "confirmed" }]);
  if (valid.value) return { state: "pending", signature: input.signature };
  // Expired: from now on it can never land. Look once more, in case it landed just before.
  const again = await read();
  if (again) return decide(again) ?? { state: "pending", signature: input.signature };
  return { state: "dropped", signature: input.signature };
}

/**
 * Wait for a sent transaction until it lands, fails or is dropped, or until
 * `timeoutMs` (default 120 s): never longer. Returns "pending" at the deadline.
 *
 * With `signedTx` (the base64 transaction every send here returns), the same
 * signed transaction goes out again every 2 seconds until it is confirmed or
 * its blockhash expires, as Helius recommends: an RPC can take a send that
 * never reaches a leader, and Solana says nothing about it. It is the same
 * transaction with the same signature, so it lands once at most and pays its
 * fee once. "dropped" is said only once its blockhash has expired and it is
 * still unseen on 3 reads after that: from then on it can never land.
 */
export async function waitForSolanaTx(
  input: { signature: string; blockhash?: string; timeoutMs?: number; signedTx?: string | null },
  opts: SolanaOptions & { sleep?: (ms: number) => Promise<void>; now?: () => number } = {}
): Promise<SolanaTxState> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const start = now();
  const deadline = start + (input.timeoutMs ?? SOLANA_DEFAULT_TIMEOUT_MS);
  let expired = false;
  let lastCheck = -Infinity;
  let lastSend = start;
  let unseenAfterExpiry = 0;
  for (;;) {
    // the blockhash first, so a status read after it counts as read after expiry
    if (!expired && input.blockhash && now() - lastCheck >= BLOCKHASH_CHECK_MS) {
      lastCheck = now();
      try {
        const valid = await rpc<{ value: boolean }>(opts, "isBlockhashValid", [input.blockhash, { commitment: "confirmed" }], CALL_TIMEOUT_MS);
        if (valid.value === false) expired = true;
      } catch {
        // no answer: it stays pending, never dropped on a guess
      }
    }
    try {
      const st = await rpc<{ value: ({ err: unknown; confirmationStatus?: string | null; slot: number } | null)[] }>(
        opts,
        "getSignatureStatuses",
        [[input.signature], { searchTransactionHistory: true }],
        CALL_TIMEOUT_MS
      );
      const v = st.value?.[0] ?? null;
      if (v) {
        if (v.err) return { state: "failed", signature: input.signature, error: v.err };
        if (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized") return { state: "landed", signature: input.signature, slot: BigInt(v.slot) };
        unseenAfterExpiry = 0; // processed: it may still confirm
      } else if (expired) {
        unseenAfterExpiry++;
      }
    } catch {
      // the RPC hiccuped: keep asking until the deadline
    }
    if (expired && unseenAfterExpiry >= DROP_CHECKS) return { state: "dropped", signature: input.signature };
    if (now() + POLL_MS > deadline) return { state: "pending", signature: input.signature };
    if (input.signedTx && !expired && now() - lastSend >= REBROADCAST_MS) {
      lastSend = now();
      await rpc<string>(opts, "sendTransaction", [input.signedTx, { encoding: "base64", skipPreflight: true, maxRetries: 0 }], CALL_TIMEOUT_MS).catch(() => undefined);
    }
    await sleep(POLL_MS);
  }
}

/** A send that did not land: `failed` or `dropped` means nothing moved and it is safe to send again. */
export class SolanaTxError extends Error {
  constructor(
    message: string,
    readonly state: "failed" | "dropped",
    readonly signature: string
  ) {
    super(message);
    this.name = "SolanaTxError";
  }
}

/**
 * What a send returns. "pending": it may still land; keep waiting with
 * waitForSolanaTx({ signature, blockhash, signedTx }) before sending again.
 */
export interface SolanaSendResult {
  signature: string;
  state: "landed" | "pending";
  /** Its blockhash, for solanaTxStatus and waitForSolanaTx. */
  blockhash: string;
  slot?: bigint;
  explorer: string;
  /** Its Solana fee and who paid it. Null when it couldn't be read from the transaction. */
  fee: SolanaPaidFee | null;
  /** The signed transaction (base64), so waitForSolanaTx can keep rebroadcasting a pending one. Null when the relay didn't hand it back. */
  signedTx: string | null;
  /** It was dropped once (Solana never picked it up) and built and sent again; this is the second send. */
  resent: boolean;
  /** How it counts to your partner account (SolanaOptions.apiKey); null without a key. */
  attribution: SolanaAttribution;
}

// ------------------------------------------------------------------ the private account

/** Keeps the account's sealed balance snapshot between runs (sealed with the account's viewing key). */
export interface SolanaSnapshotStore {
  load(): Promise<string | undefined>;
  save(snapshot: string): Promise<void>;
}

/** An open private account. Close it (closeSolanaAccount) to wipe its keys from memory. */
export interface GloamSolanaAccount {
  readonly network: SolanaNetworkKey;
  readonly index: number;
  /** The main wallet that opened it, and that adds money. */
  readonly mainAddress: string;
  /** The private account's Solana address: what someone pays privately. */
  readonly address: string;
  /** @internal */
  readonly _: AccountState;
}

type AccountState = {
  opts: SolanaOptions;
  wallet: SolanaMainWallet;
  keypair: ShieldedKeypair;
  keys: LocalKeys;
  rings: Wallet;
  client: SprClient;
  store: SolanaSnapshotStore;
};

function memoryStore(): SolanaSnapshotStore {
  let kept: string | undefined;
  return { load: async () => kept, save: async (s) => void (kept = s) };
}

const clients = new Map<string, Promise<SprClient>>();

/** The Privacy Rings client behind Gloam's endpoints, one per base URL and network. */
export function solanaRingsClient(opts: SolanaOptions = {}): Promise<SprClient> {
  const network = opts.network ?? "mainnet";
  const base = opts.baseUrl ?? GLOAM_SOLANA_BASE_URL;
  const key = `${network}:${base}`;
  let c = opts.fetch ? undefined : clients.get(key);
  if (!c) {
    c = (async () => {
      const [{ createSprClient }, { SignedTeePolicy }] = await Promise.all([import("@heliuslabs/spr"), import("@heliuslabs/spr/client")]);
      const urls = solanaEndpoints(base);
      return createSprClient({
        solanaRpcUrl: urls.rpc,
        indexerUrl: urls.spr,
        proverUrl: urls.spr,
        proverTee: SignedTeePolicy.forNetwork(network),
        commitment: "confirmed",
        priorityFeeLamports: SOLANA_RELAYED_PRIORITY_FEE,
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
      });
    })();
    if (!opts.fetch) {
      c.catch(() => clients.delete(key));
      clients.set(key, c);
    }
  }
  return c;
}

/**
 * The private account's keys from the main wallet's signature over
 * solanaAccountMessage(index): the same derivation as the Gloam app.
 */
export async function deriveSolanaAccount(walletSignature: Uint8Array, index: number): Promise<ShieldedKeypair> {
  const { ShieldedKeypair, SigningKey, initializePoseidon } = await import("@heliuslabs/spr");
  await initializePoseidon(); // the account's shielded address hashes with it
  const seed = await solanaAccountSeed(walletSignature, index);
  try {
    return ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(seed as never));
  } finally {
    seed.fill(0);
  }
}

/** The private account's address for a main wallet's signature, without opening anything. */
export async function solanaAccountAddress(walletSignature: Uint8Array, index = 0): Promise<string> {
  const keypair = await deriveSolanaAccount(walletSignature, index);
  try {
    return keypair.toSolanaSigner().address;
  } finally {
    keypair.destroy();
  }
}

/**
 * Open private account `index` (default 0) of `wallet`: one message signature,
 * nothing stored. The same wallet reopens the same account here and in the
 * Gloam app. Reads nothing private until a sync (solanaBalances).
 */
export async function openSolanaAccount(input: SolanaOptions & { wallet: SolanaMainWallet; index?: number; store?: SolanaSnapshotStore }): Promise<GloamSolanaAccount> {
  const index = input.index ?? 0;
  const network = input.network ?? "mainnet";
  const opts: SolanaOptions = {
    network,
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    ...(input.fetch ? { fetch: input.fetch } : {}),
    ...(input.apiKey ? { apiKey: input.apiKey } : {}),
  };
  apiKeyOf(opts); // a malformed key is said now, not on the first send
  if (!isSolanaAddress(input.wallet.address)) throw new Error("The main wallet's address is not a Solana address.");
  const message = solanaAccountMessage(index);
  const signature = await input.wallet.signMessage(message);
  try {
    if (!(await isPlainSolanaSignature(base58Decode(input.wallet.address), message, signature))) {
      throw new Error("This wallet signs messages in a way that can't open a Gloam private account (not a plain Ed25519 signature).");
    }
    const keypair = await deriveSolanaAccount(signature, index);
    const [client, spr] = await Promise.all([solanaRingsClient(opts), import("@heliuslabs/spr")]);
    const keys = spr.LocalKeys.fromKeypair(keypair, client.proofService);
    const store = input.store ?? memoryStore();
    let saved: Wallet | undefined;
    try {
      saved = await spr.loadPersistedWallet({ store, cipher: spr.walletSnapshotCipher(keypair) });
    } catch {
      saved = undefined; // a snapshot this account can't open: start over
    }
    const rings = saved ?? new spr.Wallet({ identity: keypair.shieldedAddress() });
    const account: GloamSolanaAccount = {
      network,
      index,
      mainAddress: input.wallet.address,
      address: keypair.toSolanaSigner().address,
      _: { opts, wallet: input.wallet, keypair, keys, rings, client, store },
    };
    await knowAssets(account);
    return account;
  } finally {
    signature.fill(0);
  }
}

/** Wipe the account's keys from memory. The wallet reopens it with the same signature. */
export function closeSolanaAccount(account: GloamSolanaAccount): void {
  try {
    account._.keys.destroy();
  } catch {}
  try {
    account._.keypair.destroy();
  } catch {}
}

/** Tell the Rings wallet the asset ids of the tokens Gloam lists, so a sync never has to scan for them. */
async function knowAssets(account: GloamSolanaAccount): Promise<void> {
  const [{ getSplAssetRegistryAddress }, { decodeSplAssetRegistry }] = await Promise.all([
    import("@heliuslabs/spr/addresses"),
    import("@heliuslabs/spr/interface"),
  ]);
  for (const a of SOLANA_ASSETS[account.network]) {
    if (!a.mint) continue;
    try {
      const acct = await account._.client.getAccount(await getSplAssetRegistryAddress(a.mint as Address));
      if (!acct?.data?.length) continue;
      const reg = decodeSplAssetRegistry(acct.data);
      if (reg.mint === a.mint) account._.rings.ensureAsset(reg.assetId, reg.mint);
    } catch {
      // read again on the next open; the sync can still name it
    }
  }
}

/** Read the account's private history from the indexer and decrypt it here. */
export async function syncSolanaAccount(account: GloamSolanaAccount, requireSlot?: bigint): Promise<void> {
  const spr = await import("@heliuslabs/spr");
  const s = account._;
  await spr.syncPersistedWallet({
    wallet: s.rings,
    keys: s.keys,
    client: s.client,
    store: s.store,
    cipher: spr.walletSnapshotCipher(s.keypair),
    ...(requireSlot === undefined ? {} : { config: { requireSlot } }),
  });
}

/** The private balance of each listed asset, in base units ({ sol, usdc, usdt, zec }). Syncs first unless `sync: false`. */
export async function solanaBalances(account: GloamSolanaAccount, opts: { sync?: boolean } = {}): Promise<Record<string, bigint>> {
  if (opts.sync !== false) await syncSolanaAccount(account);
  const byMint = new Map(account._.rings.balances(true).map((b) => [b.mint as string, b.amount]));
  const out: Record<string, bigint> = {};
  for (const a of SOLANA_ASSETS[account.network]) out[a.id] = byMint.get(a.mint ?? SOLANA_RINGS_SOL_MINT) ?? 0n;
  return out;
}

/** Whether `owner` (this account by default) can be paid privately: it has a Rings registry record. */
export async function isSolanaAccountRegistered(account: GloamSolanaAccount, owner: string = account.address): Promise<boolean> {
  const { isWalletRegistered } = await import("@heliuslabs/spr/wallet");
  return isWalletRegistered({ rpc: account._.client, owner: owner as Address });
}

const encodeTx = (tx: Transaction) => new Uint8Array(getTransactionEncoder().encode(tx));

/** A serialized transaction's blockhash (its lifetime). */
export function solanaTxBlockhash(wire: Uint8Array): string {
  const tx = getTransactionDecoder().decode(wire);
  const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as { lifetimeToken?: string };
  if (!compiled.lifetimeToken) throw new Error("This transaction has no blockhash.");
  return compiled.lifetimeToken;
}

/** Compute units a registration asks for. */
const REGISTER_COMPUTE_UNITS = 200_000;

async function relayer(opts: SolanaOptions): Promise<{ address: Address; price: number | null }> {
  const st = await solanaRelayStatus(opts);
  if (!st.on || !st.relayer) throw new Error("Gloam's Solana relay isn't on right now.");
  if (!st.funded) throw new Error("Gloam's Solana relay is out of SOL for fees right now. Try again later.");
  return { address: st.relayer as Address, price: st.priorityMicroLamports };
}

/**
 * The registration (a version 1 transaction, `payer` paying the record's
 * rent), signed by the private account with the payer's slot empty: what
 * registerSolanaAccount hands the relay. Null when it is already registered
 * with these keys; rejects when it is registered with other keys.
 */
export async function buildSolanaRegistration(account: GloamSolanaAccount, payer?: string, priorityFeeLamports: bigint = SOLANA_RELAYED_PRIORITY_FEE): Promise<Uint8Array | null> {
  const [w, ix, spr] = await Promise.all([import("@heliuslabs/spr/wallet"), import("@heliuslabs/spr/instructions"), import("@heliuslabs/spr")]);
  const s = account._;
  const feePayer = (payer ?? (await relayer(s.opts)).address) as Address;
  const existing = await w.fetchUserRecord({ rpc: s.client, owner: account.address as Address });
  if (existing) {
    await w.validateRegisteredKeypair({ rpc: s.client, owner: account.address as Address, keypair: s.keypair });
    return null;
  }
  const owner = s.keypair.toSolanaSigner();
  const shielded = s.keypair.shieldedAddress();
  const instructions = [
    await ix.getRegisterInstructionAsync({
      owner,
      payer: feePayer,
      nullifierPublicKey: shielded.nullifierPublicKey,
      viewingPublicKey: shielded.viewingPublicKey.toBytes(),
    }),
    await ix.getSetMergeEncryptionInstructionAsync({ owner, scheme: spr.MergeEncryptionScheme.PoseidonCtrV1 }),
  ];
  const lifetime = await s.client.getLatestBlockhash();
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime as never, m),
    // as the SDK compiles: version 1 counts loaded account data against this, and the default is too small
    (m) => setTransactionMessageConfig({ computeUnitLimit: REGISTER_COMPUTE_UNITS, priorityFeeLamports, loadedAccountsDataSizeLimit: 64 * 1024 * 1024 }, m),
    (m) => appendTransactionMessageInstructions(instructions as Instruction[], m)
  );
  return encodeTx((await partiallySignTransactionMessageWithSigners(message as never)) as Transaction);
}

/**
 * Publish the private account in the Rings registry, so it can be paid
 * privately by its address. Gloam's relay pays the record's rent (about
 * 0.0016 SOL). Nothing to do (signature null) when it is already registered.
 */
export async function registerSolanaAccount(
  account: GloamSolanaAccount,
  opts: { timeoutMs?: number; resendOnDrop?: boolean } = {}
): Promise<{ signature: string | null; alreadyRegistered: boolean; state?: "landed" | "pending"; blockhash?: string; signedTx?: string | null; fee?: SolanaPaidFee | null; resent?: boolean }> {
  for (let attempt = 0; ; attempt++) {
    const relay = await relayer(account._.opts);
    const wire = await buildSolanaRegistration(account, relay.address, solanaPriorityFeeFor(relay.price, REGISTER_COMPUTE_UNITS));
    // a first send that landed late is already there: nothing more to do
    if (!wire) return { signature: null, alreadyRegistered: true };
    const blockhash = solanaTxBlockhash(wire);
    const sent = await relaySend(account._.opts, wire, blockhash);
    const st = await waitForSolanaTx({ signature: sent.signature, blockhash, signedTx: sent.signedTx, timeoutMs: opts.timeoutMs ?? SOLANA_DEFAULT_TIMEOUT_MS }, account._.opts);
    if (st.state === "dropped" && attempt === 0 && opts.resendOnDrop !== false) continue;
    if (st.state === "failed") throw new SolanaTxError("The registration failed on Solana. Nothing was registered; try again.", "failed", sent.signature);
    if (st.state === "dropped") throw new SolanaTxError(DROPPED_MESSAGE("registration", attempt > 0), "dropped", sent.signature);
    const fee = solanaTxFee(wire);
    return {
      signature: sent.signature,
      alreadyRegistered: false,
      state: st.state === "landed" ? "landed" : "pending",
      blockhash,
      signedTx: sent.signedTx,
      fee: fee ? { ...fee, paidBy: "relay" } : null,
      resent: attempt > 0,
    };
  }
}

/** Why a send was dropped, in plain words: Solana never picked it up before its blockhash expired. */
const DROPPED_MESSAGE = (what: string, resent: boolean) =>
  `Solana never picked up the ${what} before its blockhash expired (about a minute), which happens when the network is busy${resent ? ", and the second try was dropped too" : ""}. Nothing moved; it is safe to send it again.`;

function assetOf(account: GloamSolanaAccount, asset: string | SolanaAsset): SolanaAsset {
  const a = typeof asset === "string" ? solanaAsset(asset, account.network) : asset;
  if (!a) throw new Error(`Gloam on Solana lists ${SOLANA_ASSETS[account.network].map((x) => x.symbol).join(", ")}; "${String(asset)}" is not one of them.`);
  return a;
}

function positive(amount: bigint): bigint {
  if (typeof amount !== "bigint" || amount <= 0n) throw new Error("The amount must be a positive bigint in base units.");
  return amount;
}

/**
 * Add money: the main wallet deposits `amount` (base units) of `asset` into
 * the private account and pays Solana's fee. Public on chain: the main
 * wallet, the asset and the amount. Built as a version 0 transaction with
 * compute-budget instructions, which every wallet signs.
 */
export async function addToSolanaPrivate(
  account: GloamSolanaAccount,
  input: { asset: string | SolanaAsset; amount: bigint; timeoutMs?: number }
): Promise<SolanaSendResult> {
  const asset = assetOf(account, input.asset);
  const amount = positive(input.amount);
  const s = account._;
  const [{ buildDepositTransaction }, { getAssociatedTokenAddress }] = await Promise.all([import("@heliuslabs/spr/wallet"), import("@heliuslabs/spr/addresses")]);
  const main = account.mainAddress as Address;
  const spl = asset.mint
    ? {
        asset: asset.mint as Address,
        splTokenAccount: await getAssociatedTokenAddress(main, asset.mint as Address, TOKEN_PROGRAM),
        splTokenProgram: TOKEN_PROGRAM,
        // the mint's one-time setup is Gloam's to do, never a user's
        createSplInterface: false,
      }
    : {};
  const [built, status] = await Promise.all([
    buildDepositTransaction({ client: s.client, feePayer: main, depositor: main, recipient: s.keypair.shieldedAddress(), amount, ...spl }),
    solanaRelayStatus(s.opts), // only for Helius's fee price; an add never goes through the relay
  ]);
  const wire = await asVersion0(account, built, main, addUnitPrice(status.priorityMicroLamports));
  const signed = await s.wallet.signTransaction(wire);
  return sendWalletSignedSolanaTx(account, signed, input.timeoutMs);
}

/**
 * Send a transaction the main wallet signed and pays for (an add), then wait
 * for it like every send here. Its signature is the main wallet's, known
 * before the send, so an unclear answer is followed on chain to landed, failed
 * or dropped: only a node's own refusal (SEND_REFUSED_CODES) means it was not
 * sent. Reading a lost answer as "not sent" let an add go out twice.
 */
export async function sendWalletSignedSolanaTx(account: GloamSolanaAccount, signed: Uint8Array, timeoutMs?: number): Promise<SolanaSendResult> {
  const tx = getTransactionDecoder().decode(signed);
  const own = (tx.signatures as Readonly<Record<string, Uint8Array | null>>)[account.mainAddress];
  if (!own || own.every((b) => b === 0)) throw new Error("The main wallet did not sign this transaction.");
  const signature = base58Encode(own);
  const blockhash = solanaTxBlockhash(signed);
  const signedTx = getBase64Decoder().decode(signed);
  try {
    await rpc<string>(account._.opts, "sendTransaction", [signedTx, { encoding: "base64", skipPreflight: false, maxRetries: 0 }]);
  } catch (e) {
    if (e instanceof SolanaRpcError && e.code !== null && SEND_REFUSED_CODES.has(e.code)) throw e;
    // no clear answer: Solana may have it, so its signature decides
  }
  const fee = solanaTxFee(signed);
  const st = await land(account, { signature, blockhash, signedTx, timeoutMs });
  // a landed add is reported to the partner API; one still pending can be reported later (attributeDeposit)
  const attribution: SolanaAttribution = st.state === "landed" ? await reportAdd(account._.opts, signature) : apiKeyOf(account._.opts) ? "not_counted" : null;
  return finish(account, st, { signature, blockhash, signedTx, fee: fee ? { ...fee, paidBy: "wallet" } : null, resent: false, what: "add", attribution });
}

function u32le(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}
function u64le(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

/** The Rings SDK's version 1 transaction rebuilt as version 0, its compute limit as an instruction, the main wallet paying. */
async function asVersion0(account: GloamSolanaAccount, built: Transaction, feePayer: Address, unitPrice: bigint = ADD_CU_PRICE): Promise<Uint8Array> {
  const compiled = getCompiledTransactionMessageDecoder().decode(built.messageBytes);
  const message = decompileTransactionMessage(compiled as never) as unknown as { instructions: readonly Instruction[]; config?: { computeUnitLimit?: number } };
  const units = message.config?.computeUnitLimit ?? 200_000;
  const lifetime = await account._.client.getLatestBlockhash();
  const budget: Instruction[] = [
    { programAddress: COMPUTE_BUDGET, data: Uint8Array.of(2, ...u32le(units)) },
    { programAddress: COMPUTE_BUDGET, data: Uint8Array.of(3, ...u64le(unitPrice)) },
  ];
  const v0 = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime as never, m),
    (m) => appendTransactionMessageInstructions([...budget, ...message.instructions], m)
  );
  return encodeTx(compileTransaction(v0 as never) as Transaction);
}

/** Wait for a send (rebroadcasting it while it is unconfirmed) until it lands, fails, is dropped, or the wait ends. */
function land(account: GloamSolanaAccount, t: { signature: string; blockhash: string; signedTx: string | null; timeoutMs: number | undefined }): Promise<SolanaTxState> {
  return waitForSolanaTx({ signature: t.signature, blockhash: t.blockhash, signedTx: t.signedTx, timeoutMs: t.timeoutMs ?? SOLANA_DEFAULT_TIMEOUT_MS }, account._.opts);
}

/** A settled send as the result: a landed one is read back into the balance; a failed or dropped one throws. */
async function finish(
  account: GloamSolanaAccount,
  st: SolanaTxState,
  t: { signature: string; blockhash: string; signedTx: string | null; fee: SolanaPaidFee | null; resent: boolean; what: string; attribution: SolanaAttribution }
): Promise<SolanaSendResult> {
  const explorer = `https://solscan.io/tx/${t.signature}${account.network === "devnet" ? "?cluster=devnet" : ""}`;
  const base = { signature: t.signature, blockhash: t.blockhash, explorer, fee: t.fee, signedTx: t.signedTx, resent: t.resent, attribution: t.attribution };
  if (st.state === "landed") {
    await syncSolanaAccount(account, st.slot).catch(() => undefined); // paid either way; the next read catches up
    return { ...base, state: "landed", slot: st.slot };
  }
  if (st.state === "pending") return { ...base, state: "pending" };
  throw new SolanaTxError(
    st.state === "failed" ? `The ${t.what} failed on Solana, so nothing moved. You can send it again.` : DROPPED_MESSAGE(t.what, t.resent),
    st.state,
    t.signature
  );
}

/** Reopen the last saved snapshot, freeing notes a build set aside but never sent. */
async function reloadWallet(account: GloamSolanaAccount): Promise<void> {
  const spr = await import("@heliuslabs/spr");
  const s = account._ as AccountState;
  try {
    const w = await spr.loadPersistedWallet({ store: s.store, cipher: spr.walletSnapshotCipher(s.keypair) });
    s.rings = w ?? new spr.Wallet({ identity: s.keypair.shieldedAddress() });
  } catch {
    s.rings = new spr.Wallet({ identity: s.keypair.shieldedAddress() });
  }
  await knowAssets(account);
}

/**
 * Build with the relay as fee payer and Helius's priority fee, sign as the
 * private account, hand to the relay, then wait while rebroadcasting. Dropped
 * (Solana never picked it up, so nothing moved): its notes are freed and it is
 * built and sent once more, unless `resendOnDrop` is false.
 */
async function relayed(
  account: GloamSolanaAccount,
  input: { timeoutMs?: number; resendOnDrop?: boolean },
  what: string,
  build: (feePayer: Address) => Promise<Transaction>
): Promise<SolanaSendResult> {
  const s = account._;
  for (let attempt = 0; ; attempt++) {
    const relay = await relayer(s.opts);
    await syncSolanaAccount(account);
    const built = await build(relay.address);
    const tx = withPriorityFee(built, solanaPriorityFeeFor(relay.price, computeUnitsOf(built.messageBytes) ?? 200_000));
    const [sigs] = await s.keypair.toSolanaSigner().signTransactions([tx as never]);
    const wire = encodeTx({ ...tx, signatures: { ...tx.signatures, ...sigs } } as Transaction);
    const blockhash = solanaTxBlockhash(wire);
    let sent: { signature: string; signedTx: string | null; attribution: SolanaAttribution };
    try {
      sent = await relaySend(s.opts, wire, blockhash);
    } catch (e) {
      // Refused before the send: free the notes. Maybe sent: keep them set aside, the caller checks the chain first.
      if (e instanceof SolanaRelayError && !e.maybeSent) await reloadWallet(account);
      throw e;
    }
    const st = await land(account, { signature: sent.signature, blockhash, signedTx: sent.signedTx, timeoutMs: input.timeoutMs });
    if (st.state === "failed" || st.state === "dropped") await reloadWallet(account);
    if (st.state === "dropped" && attempt === 0 && input.resendOnDrop !== false) continue;
    const fee = solanaTxFee(wire);
    return finish(account, st, { ...sent, blockhash, fee: fee ? { ...fee, paidBy: "relay" } : null, resent: attempt > 0, what });
  }
}

/**
 * Pay `amount` (base units) of `asset` privately to another Gloam private
 * account on Solana (a registered Privacy Rings address). Gloam's relay pays
 * the fee. Public on chain: both private accounts. Hidden: the asset and the
 * amount.
 */
export async function paySolanaPrivately(
  account: GloamSolanaAccount,
  input: { to: string; asset: string | SolanaAsset; amount: bigint; timeoutMs?: number; resendOnDrop?: boolean }
): Promise<SolanaSendResult> {
  if (!isSolanaAddress(input.to)) throw new Error("`to` is not a Solana address.");
  if (input.to === account.address) throw new Error("That is this private account itself.");
  const asset = assetOf(account, input.asset);
  const amount = positive(input.amount);
  const { buildTransferTransaction } = await import("@heliuslabs/spr/wallet");
  return relayed(account, input, "payment", (feePayer) =>
    buildTransferTransaction({
      client: account._.client,
      wallet: account._.rings,
      keys: account._.keys,
      feePayer,
      recipient: input.to as Address,
      amount,
      ...(asset.mint ? { asset: asset.mint as Address } : {}),
    })
  );
}

/**
 * Cash out `amount` (base units) of `asset` to any Solana address (the main
 * wallet, say). Gloam's relay pays the fee, and the rent of the destination's
 * token account if it has none yet. Public on chain: the private account, the
 * destination, the asset and the amount.
 */
export async function cashOutSolana(
  account: GloamSolanaAccount,
  input: { to: string; asset: string | SolanaAsset; amount: bigint; timeoutMs?: number; resendOnDrop?: boolean }
): Promise<SolanaSendResult> {
  if (!isSolanaAddress(input.to)) throw new Error("`to` is not a Solana address.");
  const asset = assetOf(account, input.asset);
  const amount = positive(input.amount);
  const { buildWithdrawalTransaction } = await import("@heliuslabs/spr/wallet");
  return relayed(account, input, "cash out", (feePayer) =>
    buildWithdrawalTransaction({
      client: account._.client,
      wallet: account._.rings,
      keys: account._.keys,
      feePayer,
      recipient: input.to as Address,
      amount,
      ...(asset.mint ? { asset: asset.mint as Address, splTokenProgram: TOKEN_PROGRAM } : {}),
    })
  );
}

/** Plain words for the Rings SDK's error codes (walks `cause`). */
export function solanaErrorMessage(e: unknown): string {
  if (e instanceof SolanaRelayError || e instanceof SolanaTxError) return e.message;
  const codes = new Set<string>();
  let cur: unknown = e;
  for (let depth = 0; cur && typeof cur === "object" && depth < 8; depth++) {
    const x = cur as { code?: unknown; causeCode?: unknown; causeCodes?: unknown; cause?: unknown };
    for (const c of [x.code, x.causeCode, ...(Array.isArray(x.causeCodes) ? x.causeCodes : [])]) if (typeof c === "string") codes.add(c);
    cur = x.cause;
  }
  const text = e instanceof Error ? e.message : String(e);
  const has = (c: string) => codes.has(c) || text.includes(c);
  if (has("WALLET_INSUFFICIENT_BALANCE")) return "The private balance is too low for that.";
  if (has("WALLET_RECIPIENT_NOT_REGISTERED")) return "That address has no registered private account yet (it must register before it can be paid privately).";
  if (has("WALLET_TOO_MANY_INPUTS")) return "That needs too many small amounts at once. Try a smaller amount.";
  if (has("WALLET_NOTE_RESERVED")) return "A payment is still settling. Try again in a minute.";
  if (has("WALLET_MISSING_SPL_TOKEN_ACCOUNT")) return "The main wallet doesn't hold that token yet.";
  if (has("WALLET_USER_RECORD_KEYS_MISMATCH") || has("WALLET_REGISTERED_KEYPAIR_MISMATCH")) return "This private account is registered with other keys.";
  return text;
}
