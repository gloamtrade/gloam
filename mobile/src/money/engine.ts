/**
 * The money engine, as the app calls it: notes and deposit proofs made inside
 * the hidden WebView (src/money/prover), where @gloamtrade/sdk's Poseidon and
 * snarkjs run. Secrets are drawn there, handed back over postMessage in the same
 * process, and never sent to any server. Only the public circuit files are
 * fetched, checked against their fingerprints (prover/artifacts.ts).
 */
import { CIRCUITS } from './prover/artifacts';
import { ask } from './prover/run';
import type { EngineAnswer, NameClaimFields, PoolRef, SendKind, SpendNote } from './prover/types';

type Hex = `0x${string}`;

export type MadeNote = EngineAnswer['makeNote'];

export const engine = {
  /** The engine is up, and which SDK it carries. */
  ping: () => ask({ op: 'ping' }),
  /** A fresh note for a deposit of `amountWei` of `asset`: secret, commitment, nullifier. */
  makeNote: (amountWei: bigint, asset: string) => ask({ op: 'makeNote', amountWei: amountWei.toString(), asset }),
  /** The commitment and nullifier a secret opens for this amount and asset. */
  openNote: (secret: string, amountWei: bigint, asset: string) => ask({ op: 'openNote', secret, amountWei: amountWei.toString(), asset }),
  /** The shieldBound proof that this note's commitment binds its amount and asset. */
  proveShield: (note: { secret: Hex; commitment: Hex }, amountWei: bigint, asset: string) =>
    ask({ op: 'proveShield', secret: note.secret, commitment: note.commitment, amountWei: amountWei.toString(), asset, files: CIRCUITS.shield }),
  /** A private send from `note` (pay, a cash out's split, or securing a received payment): proof, notes and the relay request. */
  proveSend: (pool: PoolRef, kind: SendKind, note: SpendNote, opts: { amountPayWei?: bigint; tag?: string; payNote?: string; asLink?: boolean } = {}) =>
    ask({
      op: 'proveSend',
      ...pool,
      kind,
      note,
      ...(opts.amountPayWei !== undefined ? { amountPayWei: opts.amountPayWei.toString() } : {}),
      ...(opts.tag ? { tag: opts.tag } : {}),
      ...(opts.payNote ? { payNote: opts.payNote } : {}),
      ...(opts.asLink ? { asLink: true } : {}),
      files: CIRCUITS.transfer,
    }),
  /** A cash out of a whole note to `to`, with the vault's fee read live. */
  proveCashOut: (pool: PoolRef, note: SpendNote, to: string, extra: { tokens?: string[]; payMemo?: string | null } = {}) =>
    ask({ op: 'proveCashOut', ...pool, note, to, ...extra, files: CIRCUITS.unshield }),
  /** Why a cash out to `to` would be lost, or null. */
  cashOutCheck: (pool: PoolRef, to: string, extra: { tokens?: string[]; payMemo?: string | null } = {}) => ask({ op: 'cashOutCheck', ...pool, to, ...extra }),
  /** Fetches and checks every circuit file now (about 13.5 MB, cached by the WebView), so the first send or add doesn't wait. */
  warm: () => ask({ op: 'warm', files: [CIRCUITS.transfer.wasm, CIRCUITS.transfer.zkey, CIRCUITS.shield.wasm, CIRCUITS.shield.zkey, CIRCUITS.unshield.wasm, CIRCUITS.unshield.zkey] }),
  /** A pasted claim link, read back (short links; older long ones open on gloam.trade). */
  readClaim: (text: string) => ask({ op: 'readClaim', text }),
  /** A proof of payment (gloampay1:) for a payment this account holds, for one named reader until an expiry. */
  provePayment: (pool: PoolRef, note: SpendNote, p: { verifier: string; expiresAt: number; reveal: boolean; minAmountWei?: bigint }) =>
    ask({
      op: 'provePayment',
      ...pool,
      note,
      verifier: p.verifier,
      expiresAt: p.expiresAt,
      reveal: p.reveal,
      ...(p.minAmountWei !== undefined ? { minAmountWei: p.minAmountWei.toString() } : {}),
      files: CIRCUITS.receipt,
    }),
  /** The coins the current swap router takes on a network (lowercase addresses), none while swaps are off there. */
  swapAssets: (chainId: number) => ask({ op: 'swapAssets', chainId }),
  /** What a swap of a whole note of `amountIn` gives now, or why it would stop. */
  swapQuote: (pool: PoolRef, assetIn: string, assetOut: string, amountIn: bigint) => ask({ op: 'swapQuote', ...pool, assetIn, assetOut, amountIn: amountIn.toString() }),
  /** A private swap of one whole note: the new note, the refund note and the three proofs. Nothing is sent. */
  proveSwap: (pool: PoolRef, note: SpendNote, assetOut: string, quoteId?: string) =>
    ask({ op: 'proveSwap', ...pool, note, assetOut, ...(quoteId ? { quoteId } : {}), files: { shield: CIRCUITS.shield, unshield: CIRCUITS.unshield } }),
  /** Where a swap stands, from its recovery record. */
  swapOutcome: (recovery: unknown, rpc: string[]) => ask({ op: 'swapOutcome', recovery, rpc }),
  /** Puts a swap's money waiting at its escrow back as its refund note: the relay call, or why not. Nothing is sent. */
  proveSwapRefund: (pool: PoolRef, recovery: unknown) => ask({ op: 'proveSwapRefund', ...pool, recovery, files: CIRCUITS.shield }),
  /** A private name claim from one whole note: the relay call and its refund note. Nothing is sent. */
  proveNameClaim: (pool: PoolRef, note: SpendNote, claim: NameClaimFields) =>
    ask({ op: 'proveNameClaim', ...pool, note, ...claim, files: { shield: CIRCUITS.shield, unshield: CIRCUITS.unshield } }),
  /** A name claim's waiting money put back as its refund note: the relay call. Nothing is sent. */
  proveNameRefund: (pool: PoolRef, claim: NameClaimFields, nullifier: string, amountWei: string, refund: SpendNote) =>
    ask({ op: 'proveNameRefund', ...pool, ...claim, nullifier, amountWei, refund, files: CIRCUITS.shield }),
  /** A proof of funds (gloamfunds1:): at least `thresholdWei` of one asset from 1 to 4 notes, for one named reader until an expiry. */
  proveFunds: (pool: PoolRef, notes: SpendNote[], asset: string, thresholdWei: bigint, p: { verifier: string; expiresAt: number }) =>
    ask({ op: 'proveFunds', ...pool, notes, asset, thresholdWei: thresholdWei.toString(), verifier: p.verifier, expiresAt: p.expiresAt, files: CIRCUITS.funds }),
  /** A payment request link's body (gloam.trade/r#<body>). */
  requestLink: (r: { to: string; chainId: number; asset: string; decimals: number; amount?: string; note?: string }) => ask({ op: 'requestLink', ...r }),
  /** A pasted request link, read back. */
  readRequest: (text: string, tokens: { chainId: number; asset: string; decimals: number }[]) => ask({ op: 'readRequest', text, tokens }),
  /** Whether a commitment is in the vault's tree yet. */
  leafOf: (pool: PoolRef, commitment: string) => ask({ op: 'leafOf', ...pool, commitment }),
};

export type Engine = typeof engine;
