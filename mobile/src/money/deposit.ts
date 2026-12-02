/**
 * Adding money privately from the Gloam wallet: the same deposit gloam.trade
 * makes for a Gloam (Turnkey) wallet (components/app/ShieldView, lib/depositFlow,
 * lib/embeddedGas), built on the phone.
 *
 *  1. Read the vault and the wallet: the vault takes bound deposits only
 *     (shieldVerifier), its deposit limits, the wallet's balance and allowance.
 *  2. Draw a note and prove it (the money engine), then build the calls: the
 *     approvals an ERC-20 needs (exact amounts only; USDT on Ethereum is set to
 *     0 first), and shieldBound(asset, amount, commitment, proof).
 *  3. Simulate them in order from the wallet against mainnet state (eth_simulateV1,
 *     else eth_call), and price the network fee and who pays it.
 *  4. Send, only with MONEY_SEND_LIVE on: the note is saved (sealed on the
 *     phone and in the backup) before anything goes out, as the web does.
 *
 * Planning and simulating only read the chain. Nothing here signs or sends
 * until executeDeposit, which refuses while sending is off.
 */
import {
  createPublicClient,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  fallback,
  formatUnits,
  http,
  serializeTransaction,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';

import { MONEY_SEND_LIVE } from '@/data/flags';

import { addNotesToBackup, type BackupServer } from './backupWrite';
import { GLOAM_ORIGIN, MONEY_NETWORKS, type MoneyNetwork } from './config';
import { GasNotSent, sponsorableCall } from './gasStation';
import { FEE_MANAGER, planFeeToken, setFeeTokenData } from './tempoFee';
import type { RecoveryKeys } from './recovery';
import type { NoteStore } from './vault/notes';
import type { PhoneNote } from './vault/seal';

const NATIVE: Address = '0x0000000000000000000000000000000000000000';

export const vaultAbi = [
  { type: 'function', name: 'shieldBound', stateMutability: 'payable', inputs: [{ name: 'asset', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'commitment', type: 'bytes32' }, { name: 'proof', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'shieldVerifier', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'depositLimitsOn', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'depositLimit', stateMutability: 'view', inputs: [{ name: 'asset', type: 'address' }], outputs: [{ name: 'perDeposit', type: 'uint128' }, { name: 'total', type: 'uint128' }] },
  { type: 'function', name: 'deposited', stateMutability: 'view', inputs: [{ name: 'asset', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'commitmentSeen', stateMutability: 'view', inputs: [{ name: 'commitment', type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;

/** The web's fixed gas limits (lib/shield.ts), used where the web uses them: Robinhood Chain, Elysium, BNB Chain. */
export const SHIELD_BOUND_GAS_LIMIT = 1_900_000n;
export const APPROVE_GAS_LIMIT = 120_000n;
const FIXED_GAS = new Set([4663, 99901, 56]);
export const gasFor = (chainId: number, limit: bigint): bigint | null => (FIXED_GAS.has(chainId) ? limit : null);

/** A side of a deposit limit set to type(uint128).max means no limit (web isNoLimit). */
const NO_LIMIT = (1n << 128n) - 1n;

/** What a native deposit leaves for gas, at least (web NATIVE_GAS_FLOOR). */
export const NATIVE_GAS_FLOOR = 50_000_000_000_000n;

/** Gas for Tempo's one-time FeeManager.setUserToken when it can't be estimated (Tempo charges more for new storage). */
const FEE_TOKEN_GAS_LIMIT = 600_000n;

/**
 * Where gloam.trade lets Turnkey's gas station pay a Gloam wallet's fee for a
 * deposit and its approve: NEXT_PUBLIC_TURNKEY_SPONSOR_CHAINS as the live site
 * has it (read from its scripts on 1 Dec 2026: 4663, 8453, plus testnets).
 */
export const SPONSOR_CHAINS: ReadonlySet<number> = new Set([4663, 8453]);
/** Tempo has no gas coin: fees come out of a USD stablecoin the wallet holds (web TEMPO_FEE_CHAIN_IDS). */
const TEMPO = 4217;

/** OP Stack chains add a data fee for Ethereum on top of gas times price (web gasBudget). */
const OP_STACK = new Set([8453]);
const L1_FEE_ROOM = 20_000_000_000_000n;

export function gasBudget(chainId: number, gas: bigint, maxFeePerGas: bigint): bigint {
  const base = (gas * maxFeePerGas * 12n) / 10n;
  return OP_STACK.has(chainId) ? base + L1_FEE_ROOM : base;
}

export type GasRoute = { kind: 'self' } | { kind: 'stablecoin' } | { kind: 'sponsored' } | { kind: 'none'; why: 'no-gas' | 'no-funds' };

/** The web's pickGasRoute (lib/embeddedGas), same order and rules. */
export function pickGasRoute(p: { chainId: number; balance: bigint | null; value: bigint; cost: bigint | null; sponsorable: boolean }): GasRoute {
  if (p.chainId === TEMPO) return { kind: 'stablecoin' };
  if (p.balance !== null && p.balance < p.value) return { kind: 'none', why: 'no-funds' };
  if (p.balance !== null && p.cost !== null && p.balance - p.value >= p.cost) return { kind: 'self' };
  if (p.sponsorable && p.cost !== null && SPONSOR_CHAINS.has(p.chainId)) return { kind: 'sponsored' };
  if (p.balance === null || p.cost === null) return { kind: 'self' };
  return { kind: 'none', why: 'no-gas' };
}

export type DepositToken = { symbol: string; address: Address; decimals: number; native: boolean; resetFirst: boolean };

/** USDT on Ethereum refuses to change one non-zero allowance into another (web approveResetFirst). */
const RESET_FIRST = new Set(['1:0xdac17f958d2ee523a2206206994597c13d831ec7']);

/** What can be added on a network: its stablecoins, then its priced tokens and gas coin. */
export function depositTokens(net: MoneyNetwork): DepositToken[] {
  return [...net.stables, ...net.priced].map((t) => ({
    symbol: t.symbol,
    address: t.address,
    decimals: t.decimals,
    native: t.address.toLowerCase() === NATIVE,
    resetFirst: RESET_FIRST.has(`${net.chainId}:${t.address.toLowerCase()}`),
  }));
}

/** The web's approvalSteps: none when the allowance covers it; [0, amount] for a reset-first token holding some; else [amount]. */
export function approvalSteps(token: Pick<DepositToken, 'resetFirst' | 'native'>, allowance: bigint, amount: bigint): bigint[] {
  if (token.native || allowance >= amount) return [];
  if (allowance > 0n && token.resetFirst) return [0n, amount];
  return [amount];
}

export const gasCoin = (net: MoneyNetwork) => (net.chainId === TEMPO ? 'USD' : net.chainId === 56 ? 'BNB' : net.chainId === 99901 ? 'HYPE' : 'ETH');

export function chainOf(net: MoneyNetwork) {
  const coin = gasCoin(net);
  return defineChain({ id: net.chainId, name: net.name, nativeCurrency: { name: coin, symbol: coin, decimals: 18 }, rpcUrls: { default: { http: net.rpc } } });
}

export function clientFor(net: MoneyNetwork): PublicClient {
  return createPublicClient({ chain: chainOf(net), transport: fallback(net.rpc.map((u) => http(u, { timeout: 15_000, retryCount: 1 }))) }) as PublicClient;
}

export type PlannedCall = { kind: 'approve' | 'deposit'; to: Address; data: Hex; value: bigint; gas: bigint | null };

/** The deposit's calls, from the note alone (web depositCall): approvals first, then shieldBound. */
export function depositCalls(net: MoneyNetwork, token: DepositToken, amountWei: bigint, commitment: Hex, proofBytes: Hex, approvals: bigint[]): PlannedCall[] {
  const approves: PlannedCall[] = approvals.map((v) => ({
    kind: 'approve',
    to: token.address,
    // Exactly this deposit, never an open-ended allowance (web sendApprove).
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [net.pool, v] }),
    value: 0n,
    gas: gasFor(net.chainId, APPROVE_GAS_LIMIT),
  }));
  const deposit: PlannedCall = {
    kind: 'deposit',
    to: net.pool,
    data: encodeFunctionData({ abi: vaultAbi, functionName: 'shieldBound', args: [token.address, amountWei, commitment, proofBytes] }),
    value: token.native ? amountWei : 0n,
    gas: gasFor(net.chainId, SHIELD_BOUND_GAS_LIMIT),
  };
  return [...approves, deposit];
}

export type DepositReads = {
  bound: boolean;
  limitsOn: boolean;
  /** Per deposit and room left in the vault, null where there is no limit. */
  per: bigint | null;
  room: bigint | null;
  closed: boolean;
  balance: bigint;
  gasBalance: bigint | null;
  allowance: bigint;
};

export async function readForDeposit(net: MoneyNetwork, token: DepositToken, wallet: Address, client: PublicClient = clientFor(net)): Promise<DepositReads> {
  const [verifier, limitsOn, limit, deposited, gasBalance, balance, allowance] = await Promise.all([
    client.readContract({ address: net.pool, abi: vaultAbi, functionName: 'shieldVerifier' }),
    // Pools from before deposit limits fail these reads: then there are none (as on the web).
    client.readContract({ address: net.pool, abi: vaultAbi, functionName: 'depositLimitsOn' }).catch(() => false),
    client.readContract({ address: net.pool, abi: vaultAbi, functionName: 'depositLimit', args: [token.address] }).catch(() => null),
    client.readContract({ address: net.pool, abi: vaultAbi, functionName: 'deposited', args: [token.address] }).catch(() => null),
    net.chainId === TEMPO ? Promise.resolve(null) : client.getBalance({ address: wallet }).catch(() => null),
    token.native ? client.getBalance({ address: wallet }) : client.readContract({ address: token.address, abi: erc20Abi, functionName: 'balanceOf', args: [wallet] }),
    token.native ? Promise.resolve(0n) : client.readContract({ address: token.address, abi: erc20Abi, functionName: 'allowance', args: [wallet, net.pool] }),
  ]);
  const lim = limitsOn && limit ? (limit as readonly [bigint, bigint]) : null;
  const per = lim && lim[0] !== NO_LIMIT ? lim[0] : null;
  const room = lim && lim[1] !== NO_LIMIT && deposited !== null ? (lim[1] > (deposited as bigint) ? lim[1] - (deposited as bigint) : 0n) : null;
  return {
    bound: verifier !== NATIVE,
    limitsOn: Boolean(limitsOn),
    per,
    room,
    closed: Boolean(lim && lim[1] === 0n),
    balance: balance as bigint,
    gasBalance: gasBalance as bigint | null,
    allowance: allowance as bigint,
  };
}

const show = (v: bigint, t: DepositToken) => `${Number(formatUnits(v, t.decimals)).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${t.symbol}`;

/** Why this deposit can't go, in the web's words, or null (web limitProblem and validate). */
export function depositProblem(net: MoneyNetwork, token: DepositToken, amountWei: bigint, r: DepositReads): string | null {
  if (amountWei <= 0n) return 'Amount must be greater than zero.';
  if (!r.bound) return 'This vault takes deposits a different way. Use gloam.trade for this one.';
  if (r.closed) return `${token.symbol} deposits are closed right now. Private payments and cash out still work.`;
  if (r.per !== null && amountWei > r.per) return `One deposit can be up to ${show(r.per, token)}.`;
  if (r.room !== null && amountWei > r.room) return r.room === 0n ? `The vault is at its deposit limit for ${token.symbol}. Try again later.` : `The vault has room for ${show(r.room, token)} more right now.`;
  if (amountWei > r.balance) return `Not enough ${token.symbol} in your Gloam wallet on ${net.name}.`;
  if (token.native && r.balance - amountWei < NATIVE_GAS_FLOOR) return `Leave a little ${token.symbol} for the network fee.`;
  return null;
}

export type Simulation = { ok: boolean; method: 'simulateV1' | 'call' | 'estimate'; gasUsed: (bigint | null)[]; detail: string | null };

type StateOverride = { address: Address; balance?: bigint; stateDiff?: { slot: Hex; value: Hex }[] }[];

/**
 * Runs the calls in order from the wallet against the chain as it is now, read
 * only. eth_simulateV1 carries each call's state to the next (the approval, then
 * the deposit, whose proof the vault's verifier checks). A node without it: the
 * deposit alone with eth_call when no approval comes first, else the approval's
 * gas estimate only.
 */
export async function simulateDeposit(client: PublicClient, wallet: Address, calls: PlannedCall[], stateOverrides?: StateOverride): Promise<Simulation> {
  try {
    const sim = await client.simulateCalls({
      account: wallet,
      calls: calls.map((c) => ({ to: c.to, data: c.data, value: c.value })),
      ...(stateOverrides ? { stateOverrides } : {}),
    });
    const bad = sim.results.findIndex((r) => r.status !== 'success');
    const gasUsed = sim.results.map((r) => r.gasUsed ?? null);
    if (bad === -1) return { ok: true, method: 'simulateV1', gasUsed, detail: null };
    const err = sim.results[bad].error;
    return { ok: false, method: 'simulateV1', gasUsed, detail: `${calls[bad].kind} would fail: ${err?.message?.split('\n')[0] ?? 'reverted'}` };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/simulateV1|method.*(not|does not).*(exist|available|supported)|not supported|unknown method|-32601/i.test(msg)) {
      return { ok: false, method: 'simulateV1', gasUsed: calls.map(() => null), detail: msg.split('\n')[0] };
    }
  }
  // No eth_simulateV1 on this node.
  if (calls.length === 1) {
    try {
      const c = calls[0];
      await client.call({ account: wallet, to: c.to, data: c.data, value: c.value });
      const gas = await client.estimateGas({ account: wallet, to: c.to, data: c.data, value: c.value }).catch(() => null);
      return { ok: true, method: 'call', gasUsed: [gas], detail: null };
    } catch (e) {
      return { ok: false, method: 'call', gasUsed: [null], detail: `deposit would fail: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}` };
    }
  }
  try {
    const first = calls[0];
    const gas = await client.estimateGas({ account: wallet, to: first.to, data: first.data, value: first.value });
    return { ok: true, method: 'estimate', gasUsed: [gas, ...calls.slice(1).map(() => null)], detail: 'Only the approval could be checked here: this network checks the deposit after it lands.' };
  } catch (e) {
    return { ok: false, method: 'estimate', gasUsed: calls.map(() => null), detail: `approve would fail: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}` };
  }
}

export type DepositPlan = {
  net: MoneyNetwork;
  token: DepositToken;
  amountWei: bigint;
  wallet: Address;
  reads: DepositReads;
  /** The note to save before sending; its secret is the money. */
  note: PhoneNote;
  calls: PlannedCall[];
  simulation: Simulation;
  /** The network fee at most, in the gas coin (or the stablecoin on Tempo), and who pays it. */
  fee: { coin: string; cost: bigint | null; maxFeePerGas: bigint | null; route: GasRoute };
  timing: { proveMs: number; loadMs: number };
};

export type DepositEngine = {
  makeNote: (amountWei: bigint, asset: string) => Promise<{ secret: Hex; commitment: Hex; nullifier: Hex }>;
  proveShield: (note: { secret: Hex; commitment: Hex }, amountWei: bigint, asset: string) => Promise<{ proofBytes: Hex; loadMs: number; proveMs: number }>;
};

export class DepositRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DepositRefused';
  }
}

/**
 * Everything up to the send, read only: the checks, the note, its proof, the
 * calls, their simulation and the fee. Throws DepositRefused (in words fit to
 * show) when the deposit can't go.
 */
export async function planDeposit(
  net: MoneyNetwork,
  token: DepositToken,
  amountWei: bigint,
  wallet: Address,
  engine: DepositEngine,
  opts: { client?: PublicClient; stateOverrides?: StateOverride; now?: number } = {},
): Promise<DepositPlan> {
  const client = opts.client ?? clientFor(net);
  const reads = await readForDeposit(net, token, wallet, client);
  const problem = depositProblem(net, token, amountWei, reads);
  if (problem) throw new DepositRefused(problem);
  const made = await engine.makeNote(amountWei, token.address);
  const proof = await engine.proveShield(made, amountWei, token.address);
  const calls = depositCalls(net, token, amountWei, made.commitment, proof.proofBytes, approvalSteps(token, reads.allowance, amountWei));
  const simulation = await simulateDeposit(client, wallet, calls, opts.stateOverrides);
  const now = opts.now ?? Date.now();
  const note: PhoneNote = {
    id: `${now}-${made.commitment.slice(0, 10)}`,
    chainId: net.chainId,
    pool: net.pool,
    asset: token.address,
    amountWei: amountWei.toString(),
    commitment: made.commitment,
    secret: made.secret,
    nullifier: made.nullifier,
    bound: true,
    scheme: 'poseidon',
    from: wallet,
    createdAt: now,
    status: 'open',
    source: 'local',
  };
  // The fee: each call's gas (fixed where the web fixes it, else what the simulation used plus a fifth), at the highest price.
  const fees = await client.estimateFeesPerGas().catch(() => null);
  const gas = calls.reduce<bigint | null>((sum, c, i) => {
    const g = c.gas ?? (simulation.gasUsed[i] != null ? (simulation.gasUsed[i]! * 12n) / 10n : c.kind === 'deposit' ? SHIELD_BOUND_GAS_LIMIT : APPROVE_GAS_LIMIT);
    return sum === null ? null : sum + g;
  }, 0n);
  const cost = fees?.maxFeePerGas && gas !== null ? gasBudget(net.chainId, gas, fees.maxFeePerGas) : null;
  const value = token.native ? amountWei : 0n;
  const route = pickGasRoute({ chainId: net.chainId, balance: reads.gasBalance, value, cost, sponsorable: true });
  return {
    net,
    token,
    amountWei,
    wallet,
    reads,
    note,
    calls,
    simulation,
    fee: { coin: gasCoin(net), cost, maxFeePerGas: fees?.maxFeePerGas ?? null, route },
    timing: { proveMs: proof.proveMs, loadMs: proof.loadMs },
  };
}

/** Signs and sends one EIP-1559 transaction from the Gloam wallet (Turnkey), returning its hash. */
export type SendTx = (p: { unsignedTransaction: Hex; rpcUrl: string }) => Promise<Hex>;
/** A call sent through Turnkey's gas station, Gloam paying the fee (src/money/gasStation.ts). */
export type SendSponsored = (p: { chainId: number; to: Address; data?: Hex; value?: bigint; coin: string }) => Promise<Hex>;

/**
 * Sends a planned deposit. Refuses while MONEY_SEND_LIVE is off, so nothing can
 * go out before Duke's own test. Order, as on the web: screen the wallet, save
 * the note (sealed on the phone, then in the backup) BEFORE anything is sent,
 * send each approval and wait for it, then the deposit, then mark the note landed.
 */
export async function executeDeposit(
  plan: DepositPlan,
  deps: { store: NoteStore; keys: RecoveryKeys; sendTx: SendTx; sendSponsored?: SendSponsored | null; backup?: BackupServer; client?: PublicClient },
): Promise<{ hash: Hex }> {
  if (!MONEY_SEND_LIVE) throw new DepositRefused('Sending is switched off in this build. Everything up to the send was checked.');
  if (!plan.simulation.ok) throw new DepositRefused(plan.simulation.detail ?? 'The deposit would fail.');
  const r = plan.fee.route;
  if (r.kind === 'none') throw new DepositRefused(r.why === 'no-funds' ? `Not enough ${plan.token.symbol} for this.` : `You need a little ${plan.fee.coin} on ${plan.net.name} for the network fee.`);
  const sponsored = r.kind === 'sponsored';
  if (sponsored) {
    if (!deps.sendSponsored) throw new DepositRefused(`You need a little ${plan.fee.coin} on ${plan.net.name} for the network fee.`);
    // Gloam pays the fee for two calls only: this vault's deposit and the approve for it.
    const targets = { vault: plan.net.pool, tokens: depositTokens(plan.net).filter((t) => !t.native).map((t) => t.address) };
    if (!plan.calls.every((c) => sponsorableCall({ to: c.to, data: c.data, value: c.value, targets }))) {
      throw new DepositRefused(`You need a little ${plan.fee.coin} on ${plan.net.name} for the network fee.`);
    }
  }

  const screen = await fetch(`${GLOAM_ORIGIN}/api/screen`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addresses: [plan.wallet], chainId: plan.net.chainId, asset: plan.token.address, flow: 'deposit' }),
  });
  const verdict = (await screen.json().catch(() => null)) as { allowed?: boolean; message?: string } | null;
  if (!screen.ok || !verdict?.allowed) throw new DepositRefused(verdict?.message ?? "This wallet can't add money right now.");

  // The note is the money: kept before anything is sent, out of the balance until the vault shows it.
  const pending: PhoneNote = { ...plan.note, sweepPending: true };
  await deps.store.add([pending]);
  try {
    await addNotesToBackup(deps.keys, [pending], deps.backup);
  } catch (e) {
    // Nothing was sent: the note goes again, so it never sits in the balance as money that isn't there.
    await deps.store.remove(pending.id);
    throw e;
  }

  const client = deps.client ?? clientFor(plan.net);
  let last: Hex | null = null;
  if (sponsored) {
    for (let i = 0; i < plan.calls.length; i++) {
      const c = plan.calls[i];
      try {
        last = await deps.sendSponsored!({ chainId: plan.net.chainId, to: c.to, data: c.data, value: c.value, coin: plan.fee.coin });
      } catch (e) {
        // Refused before any work: the deposit never went, so its note goes too. Maybe sent: it stays, and settles once the vault shows it.
        if (e instanceof GasNotSent) await deps.store.remove(pending.id).catch(() => undefined);
        throw e;
      }
      const receipt = await client.waitForTransactionReceipt({ hash: last, timeout: 120_000 });
      if (receipt.status !== 'success') {
        await deps.store.remove(pending.id).catch(() => undefined);
        throw new DepositRefused(c.kind === 'deposit' ? 'The deposit reverted. Nothing was taken from your wallet.' : 'The approval reverted, so nothing was deposited.');
      }
    }
    await deps.store.update(plan.note.id, { sweepPending: false, txHash: last! });
    return { hash: last! };
  }
  const fees = await client.estimateFeesPerGas();
  let nonce = await client.getTransactionCount({ address: plan.wallet, blockTag: 'pending' });
  const calls = [...plan.calls];
  if (r.kind === 'stablecoin') {
    // Tempo: with no fee token set and no pathUSD, the wallet sets one of its stablecoins first.
    const fee = await planFeeToken(client, plan.wallet, plan.net.stables).catch(() => null);
    if (fee?.action === 'none' && fee.reason === 'no-funds') {
      await deps.store.remove(pending.id).catch(() => undefined);
      throw new DepositRefused(`You need a little ${plan.net.stables.map((t) => t.symbol).join(', ')} on ${plan.net.name} for the network fee.`);
    }
    if (fee?.action === 'set') {
      const data = setFeeTokenData(fee.token);
      const est = await client.estimateGas({ account: plan.wallet, to: FEE_MANAGER, data }).catch(() => null);
      calls.unshift({ kind: 'approve', to: FEE_MANAGER, data, value: 0n, gas: est ? (est * 12n) / 10n : FEE_TOKEN_GAS_LIMIT });
    }
  }
  for (let i = 0; i < calls.length; i++) {
    const c = calls[i];
    // The fee-token call, when there is one, comes first and isn't in the simulation.
    const at = i - (calls.length - plan.calls.length);
    const gas = c.gas ?? (((at >= 0 ? plan.simulation.gasUsed[at] : null) ?? (c.kind === 'deposit' ? SHIELD_BOUND_GAS_LIMIT : APPROVE_GAS_LIMIT)) * 12n) / 10n;
    const unsignedTransaction = serializeTransaction({
      type: 'eip1559',
      chainId: plan.net.chainId,
      nonce: nonce++,
      to: c.to,
      data: c.data,
      value: c.value,
      gas,
      maxFeePerGas: fees.maxFeePerGas!,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas!,
    });
    last = await deps.sendTx({ unsignedTransaction, rpcUrl: plan.net.rpc[0] });
    const receipt = await client.waitForTransactionReceipt({ hash: last, timeout: 120_000 });
    if (receipt.status !== 'success') {
      // The deposit didn't happen, so its note goes.
      await deps.store.remove(pending.id).catch(() => undefined);
      throw new DepositRefused(
        c.kind === 'deposit' ? 'The deposit reverted. Nothing was taken from your wallet.' : at < 0 ? "Setting this wallet's fee token on Tempo didn't go through, so nothing was deposited." : 'The approval reverted, so nothing was deposited.',
      );
    }
  }
  await deps.store.update(plan.note.id, { sweepPending: false, txHash: last! });
  return { hash: last! };
}

/** The networks a deposit can be made on from the app (the EVM ones with a vault). */
export const DEPOSIT_NETWORKS = MONEY_NETWORKS;

export type WalletHolding = { net: MoneyNetwork; token: DepositToken; balance: bigint };

/**
 * The coins Add can offer on a network: every listed coin, except one that opens
 * with its limit while the vault's live limit for it is closed (or unread).
 */
export async function addableTokens(net: MoneyNetwork, c: PublicClient = clientFor(net)): Promise<DepositToken[]> {
  const listed = [...net.stables, ...net.priced];
  const gated = listed.filter((t) => t.opensWithLimit);
  if (!gated.length) return depositTokens(net);
  const on = await c.readContract({ address: net.pool, abi: vaultAbi, functionName: 'depositLimitsOn' }).catch(() => null);
  const limits = await Promise.all(
    gated.map((t) => c.readContract({ address: net.pool, abi: vaultAbi, functionName: 'depositLimit', args: [t.address] }).catch(() => null)),
  );
  const open = new Set(
    gated
      .filter((_, i) => {
        const lim = limits[i] as readonly [bigint, bigint] | null;
        // limits off: nothing is gated; unread: stays shut
        return on === false || (on === true && lim !== null && lim[0] > 0n && lim[1] > 0n);
      })
      .map((t) => t.address.toLowerCase()),
  );
  return depositTokens(net).filter((t) => !gated.some((g) => g.address.toLowerCase() === t.address.toLowerCase()) || open.has(t.address.toLowerCase()));
}

/** What the Gloam wallet holds publicly that could be added, on every network, read only. */
export async function readWalletHoldings(wallet: Address): Promise<WalletHolding[]> {
  const out: WalletHolding[] = [];
  await Promise.all(
    MONEY_NETWORKS.map(async (net) => {
      const c = clientFor(net);
      const tokens = await addableTokens(net, c).catch(() => depositTokens(net).filter((t) => ![...net.stables, ...net.priced].find((x) => x.address === t.address)?.opensWithLimit));
      const got = await Promise.allSettled(
        tokens.map((t) => (t.native ? c.getBalance({ address: wallet }) : c.readContract({ address: t.address, abi: erc20Abi, functionName: 'balanceOf', args: [wallet] }))),
      );
      got.forEach((g, i) => {
        if (g.status === 'fulfilled' && (g.value as bigint) > 0n) out.push({ net, token: tokens[i], balance: g.value as bigint });
      });
    }),
  );
  return out;
}

/** A token amount as people read it: up to 6 decimals, never rounded up. */
export function units(v: bigint, decimals: number): string {
  const s = formatUnits(v, decimals);
  const [whole, frac = ''] = s.split('.');
  const cut = frac.slice(0, 6).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}
