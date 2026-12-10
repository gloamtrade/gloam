/**
 * Sending a call that is too large for one transaction.
 *
 * A post-quantum cash out or private send carries a proof of about 150 KB. Ethereum,
 * Base, BNB Chain and Tempo nodes refuse a transaction over 131,072 bytes; Arbitrum-based
 * chains (Robinhood Chain, Elysium) 95,000. GloamProofStage (contracts/src/pq) takes part
 * of the call on chain first, as data contracts whose address follows from their bytes,
 * and its forward() puts them back in before calling the vault. The vault checks the
 * joined proof as if it came in one piece, so a call sent this way does exactly what the
 * plain call would.
 *
 * stagePlan() says whether a call needs it and how to split it: the parts to write
 * (stageMany, in batches that fit a transaction), then the forward() call. Writing is
 * idempotent: parts already written are skipped on a retry (they keep their address).
 *
 * GloamProofStage has the same address on every chain (CREATE2 deployer, salt 0). An
 * address with no code accepts any call and does nothing, so check proofStageReady()
 * before sending to it.
 */
import { concatHex, encodeFunctionData, getAddress, hexToBigInt, keccak256, size, sliceHex, toHex, type Address, type Hex } from "viem";

/** GloamProofStage on every chain (deployed by Duke with contracts/script/DeployProofStage.s.sol). */
export const PROOF_STAGE_ADDRESS: Address = "0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2";

/** The most bytes one written part holds (EIP-170 code limit, less the leading 0x00). */
export const PROOF_STAGE_PART_MAX = 24_575;

export const PROOF_STAGE_ABI = [
  { type: "function", name: "stage", stateMutability: "nonpayable", inputs: [{ name: "data", type: "bytes" }], outputs: [{ name: "part", type: "address" }] },
  { type: "function", name: "stageMany", stateMutability: "nonpayable", inputs: [{ name: "parts", type: "bytes[]" }], outputs: [{ name: "out", type: "address[]" }] },
  { type: "function", name: "partAddress", stateMutability: "view", inputs: [{ name: "data", type: "bytes" }], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "isStaged", stateMutability: "view", inputs: [{ name: "part", type: "address" }], outputs: [{ name: "", type: "bool" }] },
  {
    type: "function",
    name: "forward",
    stateMutability: "payable",
    inputs: [
      { name: "target", type: "address" },
      { name: "data", type: "bytes" },
      { name: "at", type: "uint256" },
      { name: "parts", type: "address[]" },
    ],
    outputs: [{ name: "", type: "bytes" }],
  },
  {
    type: "function",
    name: "join",
    stateMutability: "view",
    inputs: [
      { name: "data", type: "bytes" },
      { name: "at", type: "uint256" },
      { name: "parts", type: "address[]" },
    ],
    outputs: [{ name: "", type: "bytes" }],
  },
  { type: "error", name: "EmptyOrTooLong", inputs: [] },
  { type: "error", name: "WriteFailed", inputs: [] },
  { type: "error", name: "NotStaged", inputs: [{ name: "part", type: "address" }] },
  { type: "error", name: "BadCut", inputs: [] },
] as const;

/** The default limit: Ethereum, Base, BNB Chain and Tempo nodes (128 KiB). */
export const TX_MAX_BYTES_DEFAULT = 131_072;

/**
 * Each chain's limit where it is written down: Arbitrum Nitro's sequencer default on
 * Robinhood Chain, Elysium and their testnets (95,000), and Arc (5042) at the default,
 * read from its node: arc-node's transaction pool keeps reth's 128 KiB limit on a
 * transaction's encoded length (no override in its deployment config, checked 10
 * December 2026), and its gossip frame limit (256 KiB) is above that.
 */
const TX_MAX_BYTES: Readonly<Record<number, number>> = { 4663: 95_000, 46630: 95_000, 99901: 95_000, 99801: 95_000, 5042: 131_072 };

/**
 * How many parts one stageMany may write, by the chain's per-transaction gas cap. A full
 * part costs about 5.3M gas to write on most chains; Tempo prices new code about five
 * times higher, so one part each (about 25M of its 30M). Arc caps a transaction at
 * 16,777,216 gas (EIP-7825, read 10 December 2026), so two parts (about 10.6M), as on
 * Ethereum, Base and BNB Chain.
 */
const PARTS_PER_TX: Readonly<Record<number, number>> = { 4217: 1, 42431: 1, 4663: 3, 46630: 3, 99901: 3, 99801: 3, 5042: 2 };
const PARTS_PER_TX_DEFAULT = 2;

/** How many parts one stageMany writes on a chain. */
export function partsPerTx(chainId: number): number {
  return PARTS_PER_TX[chainId] ?? PARTS_PER_TX_DEFAULT;
}

/** Room kept for the signed transaction around its calldata (type, nonce, fees, gas, to, value, signature). */
export const TX_ENVELOPE_BYTES = 512;

/** The largest signed transaction a chain's nodes accept, in bytes. */
export function txMaxBytes(chainId: number): number {
  return TX_MAX_BYTES[chainId] ?? TX_MAX_BYTES_DEFAULT;
}

/** Whether calldata of `bytes` fits one transaction on the chain. */
export function fitsOneTx(chainId: number, bytes: number): boolean {
  return bytes + TX_ENVELOPE_BYTES <= txMaxBytes(chainId);
}

/** Where a part of `data` is written by `stage` (CREATE2, salt 0, init code that returns 0x00 || data). */
export function proofPartAddress(data: Hex, stage: Address = PROOF_STAGE_ADDRESS): Address {
  const n = size(data);
  if (n === 0 || n > PROOF_STAGE_PART_MAX) throw new Error("A written part holds 1 to 24,575 bytes.");
  const init = concatHex(["0x61", toHex(n + 1, { size: 2 }), "0x80600c6000396000f3", "0x00", data]);
  const hash = keccak256(concatHex(["0xff", stage, toHex(0n, { size: 32 }), keccak256(init)]));
  return getAddress(sliceHex(hash, 12));
}

export type StagePlan = {
  /** GloamProofStage. */
  stage: Address;
  /** Whom forward() calls (the vault). */
  target: Address;
  /** The whole call, as the target gets it. */
  call: Hex;
  /** The call with the written parts cut out. */
  data: Hex;
  /** Where the parts go back in (a byte offset into `data`). */
  at: number;
  /** The bytes written first, in order. */
  parts: Hex[];
  /** Their addresses, in order. */
  addresses: Address[];
  /** stageMany calls, each fitting one transaction: [calldata, the indexes of the parts it writes]. */
  writes: { data: Hex; parts: number[] }[];
  /** The calldata of forward(target, data, at, addresses): what the last transaction carries. */
  forward: Hex;
};

function pad32(n: number): number {
  return Math.ceil(n / 32) * 32;
}

/**
 * How to send `call` to `target` on `chainId`: null when it fits one transaction, else the
 * parts to write and the forward() call. Cuts only inside the call's first dynamic argument
 * (the proof, for the vault's unshield and transfer).
 */
export function stagePlan(
  chainId: number,
  target: Address,
  call: Hex,
  opts: { stage?: Address; maxTxBytes?: number; partsPerTx?: number } = {}
): StagePlan | null {
  const maxTx = opts.maxTxBytes ?? txMaxBytes(chainId);
  const total = size(call);
  if (total + TX_ENVELOPE_BYTES <= maxTx) return null;
  if (total < 4 + 32 + 32) throw new Error("This call has no bytes argument to cut.");
  const head = Number(hexToBigInt(sliceHex(call, 4, 36)));
  const at = 4 + head + 32;
  if (head < 32 || at > total) throw new Error("This call has no bytes argument to cut.");
  const argLen = Number(hexToBigInt(sliceHex(call, at - 32, at)));
  if (at + argLen > total) throw new Error("This call's first bytes argument runs past its end.");
  return stagePlanWithin(chainId, target, call, at, argLen, opts);
}

/**
 * Where a private swap's note proof sits in its call: the bytes of the first field of the
 * call's first argument, a tuple (GloamVaultSwap2.swap(Spend s, ...): s.proof). Throws on a
 * call shaped otherwise.
 */
export function swapProofSpan(call: Hex): { at: number; len: number } {
  const total = size(call);
  const word = (from: number) => {
    if (from + 32 > total) throw new Error("This is not a swap call.");
    return hexToBigInt(sliceHex(call, from, from + 32));
  };
  const s = 4n + word(4);
  if (s > BigInt(total)) throw new Error("This is not a swap call.");
  const field = s + word(Number(s));
  if (field + 32n > BigInt(total)) throw new Error("This is not a swap call.");
  const len = word(Number(field));
  const at = field + 32n;
  if (at + len > BigInt(total)) throw new Error("This swap's proof runs past the end of its call.");
  return { at: Number(at), len: Number(len) };
}

/**
 * How to send a private swap through a router bound to a post-quantum vault: null when it
 * fits one transaction (a refund, whose spend and new-note proofs are placeholders), else
 * the parts and forward(router, ...). The cut is wholly inside the note's unshield proof
 * (s.proof), so what is written first is proof bytes alone, as for a cash out: nothing in
 * the parts says which assets or amounts the swap moves. A happy-path swap carries a
 * placeholder refund proof (the router reads it only when refunding), which keeps the
 * call near 210 KB, so the cut always fits inside s.proof.
 */
export function swapStagePlan(
  chainId: number,
  router: Address,
  call: Hex,
  opts: { stage?: Address; maxTxBytes?: number; partsPerTx?: number } = {}
): StagePlan | null {
  const maxTx = opts.maxTxBytes ?? txMaxBytes(chainId);
  if (size(call) + TX_ENVELOPE_BYTES <= maxTx) return null;
  const { at, len } = swapProofSpan(call);
  return stagePlanWithin(chainId, router, call, at, len, opts);
}

/**
 * The plan for `call`, cutting only inside bytes [at, at + len) of it, from `at` on: as
 * little as keeps forward() within one transaction. Null when the call fits as it is.
 */
export function stagePlanWithin(
  chainId: number,
  target: Address,
  call: Hex,
  at: number,
  argLen: number,
  opts: { stage?: Address; maxTxBytes?: number; partsPerTx?: number } = {}
): StagePlan | null {
  const maxTx = opts.maxTxBytes ?? txMaxBytes(chainId);
  const total = size(call);
  if (total + TX_ENVELOPE_BYTES <= maxTx) return null;
  const stage = opts.stage ?? PROOF_STAGE_ADDRESS;
  if (!Number.isInteger(at) || !Number.isInteger(argLen) || at < 4 || argLen < 0 || at + argLen > total) {
    throw new Error("The part to cut lies outside this call.");
  }

  // forward(target, data, at, parts): selector, four head words, data's length and padded
  // bytes, the parts' length and one word each.
  let cut = 0;
  let n = 1;
  for (; n <= 32; n++) {
    const room = maxTx - TX_ENVELOPE_BYTES - (4 + 4 * 32 + 32 + 32 + 32 * n);
    const keep = Math.floor(room / 32) * 32; // the most `data` may be, padded
    cut = total - keep;
    if (cut <= 0) return null;
    if (cut <= n * PROOF_STAGE_PART_MAX) break;
  }
  if (n > 32 || cut > argLen) throw new Error("This call is too large to send even in parts.");
  n = Math.ceil(cut / PROOF_STAGE_PART_MAX);

  const gone = sliceHex(call, at, at + cut);
  const parts: Hex[] = [];
  for (let i = 0; i < n; i++) {
    const from = i * PROOF_STAGE_PART_MAX;
    parts.push(sliceHex(gone, from, Math.min(cut, from + PROOF_STAGE_PART_MAX)));
  }
  const data = concatHex([sliceHex(call, 0, at), sliceHex(call, at + cut)]);
  const addresses = parts.map((p) => proofPartAddress(p, stage));

  // As many parts per write as fit the size limit and the chain's gas cap.
  const perTx = Math.max(1, opts.partsPerTx ?? partsPerTx(chainId));
  const writes: StagePlan["writes"] = [];
  let i = 0;
  while (i < parts.length) {
    const idx = [i];
    let bytes = 4 + 32 + 32 + 32 + 32 + pad32(size(parts[i]!));
    let j = i + 1;
    while (j < parts.length && idx.length < perTx) {
      const more = bytes + 32 + 32 + pad32(size(parts[j]!));
      if (more + TX_ENVELOPE_BYTES > maxTx) break;
      bytes = more;
      idx.push(j);
      j++;
    }
    writes.push({ data: encodeFunctionData({ abi: PROOF_STAGE_ABI, functionName: "stageMany", args: [idx.map((k) => parts[k]!)] }), parts: idx });
    i = j;
  }

  const forward = encodeFunctionData({ abi: PROOF_STAGE_ABI, functionName: "forward", args: [target, data, BigInt(at), addresses] });
  if (size(forward) + TX_ENVELOPE_BYTES > maxTx) throw new Error("The cut call still does not fit one transaction.");
  return { stage, target, call, data, at, parts, addresses, writes, forward };
}

/** The call forward() makes from a plan, rebuilt off chain: equals `plan.call`. */
export function joinPlan(plan: Pick<StagePlan, "data" | "at" | "parts">): Hex {
  return concatHex([sliceHex(plan.data, 0, plan.at), ...plan.parts, sliceHex(plan.data, plan.at)]);
}

/** The writes still to send: stageMany for only the parts not written yet (empty when all are). */
export function remainingWrites(plan: StagePlan, written: readonly boolean[]): StagePlan["writes"] {
  const out: StagePlan["writes"] = [];
  for (const w of plan.writes) {
    const left = w.parts.filter((k) => !written[k]);
    if (left.length === 0) continue;
    out.push({ data: encodeFunctionData({ abi: PROOF_STAGE_ABI, functionName: "stageMany", args: [left.map((k) => plan.parts[k]!)] }), parts: left });
  }
  return out;
}

type CodeReader = { getCode(args: { address: Address }): Promise<Hex | undefined> };

/** Whether GloamProofStage is deployed on the chain `client` reads. */
export async function proofStageReady(client: CodeReader, stage: Address = PROOF_STAGE_ADDRESS): Promise<boolean> {
  const code = await client.getCode({ address: stage });
  return !!code && code !== "0x";
}

/** Which of the plan's parts are already written (a part holds 0x00 then its bytes). */
export async function writtenParts(client: CodeReader, plan: Pick<StagePlan, "addresses">): Promise<boolean[]> {
  return Promise.all(
    plan.addresses.map(async (a) => {
      const code = await client.getCode({ address: a });
      return !!code && size(code) > 1;
    })
  );
}

type ReceiptReader = CodeReader & { waitForTransactionReceipt(args: { hash: Hex }): Promise<{ status: "success" | "reverted" }> };

/**
 * Writes the plan's parts not on chain yet, one stageMany per transaction, each waited for
 * (forward() reads them). `send` sends one transaction from the caller's wallet. Throws if
 * GloamProofStage is not deployed or a write reverts; what landed is kept for a retry.
 * Returns how many transactions it sent.
 */
export async function writeStagedParts(
  send: (tx: { to: Address; data: Hex }) => Promise<Hex>,
  client: ReceiptReader,
  plan: StagePlan,
  onStep?: (done: number, of: number) => void
): Promise<number> {
  if (!(await proofStageReady(client, plan.stage))) throw new Error(PROOF_STAGE_NOT_READY_MESSAGE);
  const writes = remainingWrites(plan, await writtenParts(client, plan));
  for (let k = 0; k < writes.length; k++) {
    onStep?.(k, writes.length);
    const hash = await send({ to: plan.stage, data: writes[k]!.data });
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error("Writing part of the proof reverted. Nothing was paid; try again.");
  }
  return writes.length;
}

export const PROOF_STAGE_NOT_READY_MESSAGE = "This network cannot send post-quantum payments yet.";
