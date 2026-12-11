/**
 * The names desk wired to the real chains (lib/namesDesk has the rules).
 * Server only. Nothing here runs unless NEXT_PUBLIC_NAMES_ANY_CHAIN is on and
 * every secret below is set (deskConfig); no value is ever logged or returned.
 *
 *   GLOAM_NAMES_DESK_RECEIVE_KEY  the desk's receive key, JSON { privateJwk, mlkemSeed }
 *                                 as generateReceiveKey() makes it. Its Gloam address is
 *                                 where quotes are paid; it opens the payments sealed to it.
 *   GLOAM_NAMES_DESK_WALLET_KEY   the names wallet on Robinhood Chain (0x + 64 hex). It
 *                                 holds $GLOAM for names and ETH for gas, and pays the
 *                                 registry. Use it for nothing else: the desk reads its
 *                                 nonce to tell whether a transaction can still land.
 *   GLOAM_NAMES_DESK_SEAL_KEY     32 bytes (hex or base64): seals the notes kept in Redis.
 *   GLOAM_NAMES_DESK_PAYOUT_TO    a Gloam address (public): where payments go once the
 *                                 name landed, to buy back the $GLOAM spent.
 *   GLOAM_NAMES_DESK_DAILY_CAP    optional, names a day across the desk (default 50).
 *
 * It also needs what the relay needs (relayer keys funded on each chain, the
 * server RPCs) and Upstash Redis.
 */
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  getAddress,
  isAddress,
  keccak256,
  zeroAddress,
  encodeFunctionData,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import {
  POOL_STATE_ABI,
  buildPrivateSendIntent,
  fieldToHex,
  hexToField,
  noteNullifierPoseidon,
  receiveKeyTag,
  scanIncomingPayments,
  sweepChainFromClient,
  sweepReceivedNote,
  transferCallArgs,
  type ReceiveKey,
  type SweepChain,
} from "@gloamtrade/sdk";
import { getNetwork, type GloamNetwork } from "./networks";
import { proofSystemFor, vaultsOf } from "./pqVaults";
import { serverTransport } from "./serverRpc";
import { redisConfigured } from "./tractionStore";
import { buildNotePackage, encodeNotePackage } from "./notePackage";
import { encryptTicketForTag, isPostQuantumAddress, isValidReceiveTag, receiveTagMlkemKey, receiveTagPoint } from "./receiveTag";
import { ticketToMemoBytes } from "./payMemo";
import { GLOAM_NAMES_ADDRESS, NAMES_PQ_ADDRESS, NAME_YEARS, gloamNamesAbi, gloamNamesPQAbi, isValidName, nameProblem } from "./gloamNames";
import { isDollarStable, nativeTokenFor, shieldTokensFor, supportsNativeShield } from "./tokens";
import { loadBnbUsd, loadEthUsd, loadHypeUsd } from "./live-quotes";
import { loadTokenMarks } from "./tokenMarksServer";
import { GLOAM_TOKEN } from "./buybacks";
import { feeAddressFor } from "./partnerFeeMath";
import type { Partner } from "./partners";
import { namesAnyChainOn } from "./namesAnyChain";
import { refundFloorWei } from "./namesQuote";
import { redisDeskStore, sealKeyBytes } from "./namesDeskStore";
import { transferProver } from "./namesDeskProver";
import {
  createQuote,
  quoteState,
  quoteView,
  runDesk,
  QuoteRefused,
  registerHolder,
  type DeskChain,
  type DeskDeps,
  type DeskNote,
  type DeskStore,
  type DeskVault,
  type NameTx,
  type NamesSide,
  type QuotePartner,
  type QuoteRecord,
  type RunReport,
} from "./namesDesk";

// ---------------------------------------------------------------- config

export type DeskConfig = {
  receiveKey: ReceiveKey;
  payTo: string;
  wallet: PrivateKeyAccount;
  sealKey: Buffer;
  payoutTo: string;
  dailyCap: number;
};

/** The desk's settings, or the names of what is missing (never their values). */
export function deskConfig(env: NodeJS.ProcessEnv = process.env): { ok: true; config: DeskConfig } | { ok: false; missing: string[] } {
  const missing: string[] = [];
  if (!namesAnyChainOn()) missing.push("NEXT_PUBLIC_NAMES_ANY_CHAIN");
  if (!GLOAM_NAMES_ADDRESS) missing.push("GLOAM_NAMES_ADDRESS");
  let receiveKey: ReceiveKey | null = null;
  try {
    const raw = JSON.parse(env.GLOAM_NAMES_DESK_RECEIVE_KEY ?? "") as Partial<ReceiveKey>;
    if (raw && typeof raw === "object" && raw.privateJwk) {
      const tag = receiveKeyTag({ privateJwk: raw.privateJwk, mlkemSeed: raw.mlkemSeed });
      receiveKey = { tag, privateJwk: raw.privateJwk, ...(raw.mlkemSeed ? { mlkemSeed: raw.mlkemSeed } : {}) };
    }
  } catch {
    receiveKey = null;
  }
  if (!receiveKey) missing.push("GLOAM_NAMES_DESK_RECEIVE_KEY");
  let wallet: PrivateKeyAccount | null = null;
  const wk = env.GLOAM_NAMES_DESK_WALLET_KEY?.trim();
  if (wk && /^(0x)?[0-9a-fA-F]{64}$/.test(wk)) wallet = privateKeyToAccount((wk.startsWith("0x") ? wk : `0x${wk}`) as Hex);
  if (!wallet) missing.push("GLOAM_NAMES_DESK_WALLET_KEY");
  const sealKey = sealKeyBytes(env.GLOAM_NAMES_DESK_SEAL_KEY);
  if (!sealKey) missing.push("GLOAM_NAMES_DESK_SEAL_KEY");
  const payoutTo = env.GLOAM_NAMES_DESK_PAYOUT_TO?.trim() ?? "";
  if (!isValidReceiveTag(payoutTo)) missing.push("GLOAM_NAMES_DESK_PAYOUT_TO");
  if (!redisConfigured()) missing.push("UPSTASH_REDIS_REST_URL");
  const cap = Number(env.GLOAM_NAMES_DESK_DAILY_CAP ?? "50");
  if (missing.length) return { ok: false, missing };
  return {
    ok: true,
    config: {
      receiveKey: receiveKey!,
      payTo: receiveKey!.tag,
      wallet: wallet!,
      sealKey: sealKey!,
      payoutTo,
      dailyCap: Number.isInteger(cap) && cap > 0 ? cap : 50,
    },
  };
}

// ---------------------------------------------------------------- chains

/** Mainnets the desk takes payments on: a live vault, a payment board and the relay open there. */
export async function deskNetworks(): Promise<GloamNetwork[]> {
  const { relayNetworks } = await import("./relay/server");
  return relayNetworks().filter((n) => !n.testnet && n.payMemo && n.pool);
}

function deskVaultsOf(net: GloamNetwork): DeskVault[] {
  return vaultsOf(net).map((v) => ({ chainId: net.chainId, pool: v.pool, legacy: v.legacy }));
}

async function netFor(v: DeskVault): Promise<GloamNetwork> {
  const { networkForChain, vaultNetwork } = await import("./relay/server");
  return vaultNetwork(networkForChain(v.chainId), v.pool);
}

async function clientFor(v: DeskVault): Promise<PublicClient> {
  const { relayPublicClient } = await import("./relay/server");
  return relayPublicClient(await netFor(v));
}

const sweepChains = new Map<string, SweepChain>();

async function sweepChainFor(v: DeskVault): Promise<SweepChain> {
  const id = `${v.chainId}:${v.pool.toLowerCase()}`;
  const hit = sweepChains.get(id);
  if (hit) return hit;
  const net = await netFor(v);
  const { getLeafSnapshot } = await import("./leafIndexServer");
  // the SDK carries its own viem: the client is the same object either way
  const c = sweepChainFromClient((await clientFor(v)) as never, {
    pool: v.pool,
    fromBlock: net.deployBlock ?? 0n,
    // the server's own leaf list for the pool: checked against the pool's root like any seed
    seed: () => getLeafSnapshot(net.key, (t) => void t(), v.legacy ? "old" : "live").catch(() => null),
  });
  sweepChains.set(id, c);
  return c;
}

const provers = new Map<string, ReturnType<typeof transferProver>>();

async function proverFor(v: DeskVault) {
  const net = await netFor(v);
  const system = proofSystemFor(net, v.pool) === "pq" ? "pq" : "groth16";
  const id = `${system}:${net.ceremony}`;
  let p = provers.get(id);
  if (!p) {
    p = transferProver(system, net.ceremony);
    provers.set(id, p);
  }
  return p;
}

const toDesk = (n: { secret: Hex; commitment: Hex; amountWei: string; asset: Address }): DeskNote => ({
  secret: n.secret,
  commitment: n.commitment,
  amountWei: n.amountWei,
  asset: n.asset,
});

async function nullifierOf(note: DeskNote): Promise<Hex> {
  return fieldToHex(await noteNullifierPoseidon(hexToField(note.secret), hexToField(note.commitment)));
}

const blockTimes = new Map<string, number>();

function realChain(cfg: DeskConfig): DeskChain {
  return {
    async scan(v, from) {
      const net = await netFor(v);
      const client = await clientFor(v);
      const { payments, scannedTo } = await scanIncomingPayments({
        client: client as never,
        // the scan reads only the chain id, the vault and its deploy block from the network
        network: { chainId: v.chainId, pool: v.pool, deployBlock: net.deployBlock ?? 0n } as never,
        receiveKey: cfg.receiveKey,
        fromBlock: from,
        board: net.payMemo!,
      });
      const out = [];
      for (const p of payments) {
        let at: number | null = null;
        if (p.blockNumber !== null) {
          const id = `${v.chainId}:${p.blockNumber}`;
          at = blockTimes.get(id) ?? null;
          if (at === null) {
            const b = await client.getBlock({ blockNumber: p.blockNumber }).catch(() => null);
            if (b) {
              at = Number(b.timestamp) * 1000;
              if (blockTimes.size > 2000) blockTimes.clear();
              blockTimes.set(id, at);
            }
          }
        }
        out.push({ commitment: p.commitment, nullifier: p.nullifier, amountWei: p.amountWei, asset: p.asset, note: p.note, received: toDesk(p.notePackage), at });
      }
      return { payments: out, scannedTo };
    },
    async head(v) {
      return (await clientFor(v)).getBlockNumber({ cacheTime: 0 });
    },
    async spent(v, nullifier) {
      return (await clientFor(v)).readContract({ address: v.pool, abi: POOL_STATE_ABI, functionName: "isSpent", args: [nullifier] });
    },
    async seen(v, commitment) {
      return (await clientFor(v)).readContract({ address: v.pool, abi: POOL_STATE_ABI, functionName: "commitmentSeen", args: [commitment] });
    },
    nullifierOf,
    async secure(v, note, keep) {
      const net = await netFor(v);
      const r = await sweepReceivedNote({
        note: { ...note, nullifier: await nullifierOf(note) },
        poolAddress: v.pool,
        chainId: v.chainId,
        prove: await proverFor(v),
        chain: await sweepChainFor(v),
        submit: (intent) => submit(net, transferCallArgs(intent)),
        beforeSubmit: (fresh) => keep(toDesk(fresh)),
      });
      return { status: r.status, reason: r.reason };
    },
    async send(v, note, plan, keep) {
      const net = await netFor(v);
      const path = await (await sweepChainFor(v)).pathForCommitment(note.commitment);
      if (!path) return { hash: null, problem: "not_in_tree" };
      const amount = BigInt(note.amountWei);
      if (plan.pay.wei <= 0n || plan.pay.wei > amount) return { hash: null, problem: "bad_amount" };
      const intent = await buildPrivateSendIntent({
        secretHex: note.secret,
        amountInWei: amount,
        amountPayWei: plan.pay.wei,
        asset: note.asset,
        path,
        prove: await proverFor(v),
        poolAddress: v.pool,
        chainId: v.chainId,
      });
      const seal = async (n: { secret: Hex; commitment: Hex; amountWei: string; asset: Address }, to: string, text: string) =>
        encryptTicketForTag(
          encodeNotePackage(buildNotePackage({ pool: v.pool, asset: n.asset, amountWei: n.amountWei, secret: n.secret, commitment: n.commitment, note: text, chainId: v.chainId })),
          to
        );
      const memos = [{ commitment: intent.paymentNote.commitment, sealed: await seal(intent.paymentNote, plan.pay.to, plan.pay.note), posted: false }];
      if (plan.rest && BigInt(intent.changeNote.amountWei) > 0n) {
        memos.push({ commitment: intent.changeNote.commitment, sealed: await seal(intent.changeNote, plan.rest.to, plan.rest.note), posted: false });
      }
      const args = transferCallArgs(intent);
      await keep({ kind: plan.kind, from: "0x", commitments: [args[3][0], args[3][1]], memos, hash: null, at: Date.now() });
      try {
        return { hash: await submit(net, args), problem: null };
      } catch (e) {
        return { hash: null, problem: e instanceof Error ? e.message.slice(0, 200) : "send failed" };
      }
    },
    async postMemo(v, commitment, sealed) {
      const { memoTicket, relayMemo } = await import("./relay/server");
      const net = await netFor(v);
      await relayMemo(net, { paymentCommitment: commitment, memo: ticketToMemoBytes(sealed), ticket: memoTicket(v.chainId, commitment) ?? undefined });
    },
  };
}

/** Sends a transfer through the relay, in this process. A send that may have gone out throws with maybeSent, as the SDK's sweep expects. */
async function submit(net: GloamNetwork, args: readonly [Hex, Hex, Hex, readonly [Hex, Hex]]): Promise<Hex> {
  const { RelayError, relayTransfer } = await import("./relay/server");
  try {
    return await relayTransfer(net, { proof: args[0], root: args[1], nullifier: args[2], commitments: [args[3][0], args[3][1]] }, "names-desk");
  } catch (e) {
    if (e instanceof RelayError && e.code === "maybe_sent") throw Object.assign(new Error(e.message), { maybeSent: true });
    throw e;
  }
}

// ---------------------------------------------------------------- Robinhood Chain

/** Enough ETH for a few registry writes on Robinhood Chain (adding an ML-KEM key is the largest). */
const GAS_FLOOR_WEI = 3n * 10n ** 14n;

function rhNet(): GloamNetwork {
  return getNetwork("robinhood-mainnet");
}

let rhClient: PublicClient | null = null;
function rhRead(): PublicClient {
  if (!rhClient) rhClient = createPublicClient({ chain: rhNet().chain, transport: serverTransport(rhNet(), { timeout: 20_000, retryCount: 1 }) }) as PublicClient;
  return rhClient;
}

function rhNames(cfg: DeskConfig, isPqTag: (t: string) => boolean): NamesSide {
  const registry = GLOAM_NAMES_ADDRESS!;
  const wallet = cfg.wallet.address;
  const send = createWalletClient({
    account: cfg.wallet,
    chain: rhNet().chain,
    transport: serverTransport(rhNet(), { timeout: 30_000, retryCount: 0 }, { sendOnce: true }),
  });
  const side: NamesSide = {
    wallet,
    pq: NAMES_PQ_ADDRESS !== null,
    async read(name, years) {
      const [free, priceWei] = await Promise.all([
        rhRead().readContract({ address: registry, abi: gloamNamesAbi, functionName: "available", args: [name, wallet] }),
        rhRead().readContract({ address: registry, abi: gloamNamesAbi, functionName: "priceOf", args: [name, BigInt(years)] }),
      ]);
      return { free, priceWei };
    },
    async allowance() {
      return rhRead().readContract({ address: GLOAM_TOKEN, abi: erc20Abi, functionName: "allowance", args: [wallet, registry] });
    },
    async funds() {
      const [gloamWei, eth] = await Promise.all([
        rhRead().readContract({ address: GLOAM_TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }),
        rhRead().getBalance({ address: wallet }),
      ]);
      return { gloamWei, gasOk: eth >= GAS_FLOOR_WEI };
    },
    async sign(what, q, priceWei, now) {
      let to: Address = registry;
      let data: Hex;
      if (what === "approve") {
        to = GLOAM_TOKEN;
        data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [registry, priceWei] });
      } else if (what === "register") {
        const point = receiveTagPoint(q.tag);
        if (!point) throw new Error("the quote's address has no key");
        data = encodeFunctionData({ abi: gloamNamesAbi, functionName: "register", args: [q.name, point.x, point.y, registerHolder({ names: side, isPqTag }, q), BigInt(q.years)] });
      } else if (what === "pq_key") {
        const key = receiveTagMlkemKey(q.tag);
        if (!key || !NAMES_PQ_ADDRESS) throw new Error("no post-quantum key to add");
        to = NAMES_PQ_ADDRESS;
        data = encodeFunctionData({ abi: gloamNamesPQAbi, functionName: "setPQKey", args: [q.name, key] });
      } else {
        data = encodeFunctionData({ abi: gloamNamesAbi, functionName: "transferName", args: [q.name, q.holder] });
      }
      const nonce = await rhRead().getTransactionCount({ address: wallet, blockTag: "pending" });
      const req = await send.prepareTransactionRequest({ account: cfg.wallet, to, data, nonce, chain: rhNet().chain });
      const raw = await cfg.wallet.signTransaction(req as never);
      return { what, hash: keccak256(raw), nonce, raw, at: now, sentAt: now };
    },
    async broadcast(tx: NameTx) {
      try {
        await send.sendRawTransaction({ serializedTransaction: tx.raw });
      } catch (e) {
        // the node has it already, or it landed: status() reads the outcome
        if (/already known|nonce too low|already imported/i.test(e instanceof Error ? e.message : String(e))) return;
        throw e;
      }
    },
    async status(tx) {
      const receipt = () => rhRead().getTransactionReceipt({ hash: tx.hash }).catch(() => null);
      let r = await receipt();
      if (r) return r.status === "success" ? "landed" : "reverted";
      const mined = await rhRead().getTransactionCount({ address: wallet, blockTag: "latest" });
      if (mined <= tx.nonce) return "pending";
      // the nonce moved on: read the receipt once more before calling it dropped (a node behind on receipts)
      await new Promise((res) => setTimeout(res, 3_000));
      r = await receipt();
      if (r) return r.status === "success" ? "landed" : "reverted";
      return "dropped";
    },
    async heldFor(q, holder) {
      const [h, x, y, expires] = await rhRead().readContract({ address: registry, abi: gloamNamesAbi, functionName: "resolve", args: [q.name] });
      const point = receiveTagPoint(q.tag);
      return (
        Boolean(point) &&
        h.toLowerCase() === holder.toLowerCase() &&
        x.toLowerCase() === point!.x.toLowerCase() &&
        y.toLowerCase() === point!.y.toLowerCase() &&
        Number(expires) * 1000 > Date.now()
      );
    },
  };
  return side;
}

// ---------------------------------------------------------------- prices

let gloamPrice: { usd: number; at: number } | null = null;
/** A $GLOAM price older than this is read again; one that can't be read leaves quotes off. */
const GLOAM_PRICE_MS = 60_000;
/** Pools thinner than this are left out: their price is too easy to push around. */
const GLOAM_MIN_LIQUIDITY_USD = 10_000;

/** $GLOAM in dollars from its deepest pool on Robinhood Chain, fresh within a minute, else null. */
export async function deskGloamUsd(): Promise<number | null> {
  if (gloamPrice && Date.now() - gloamPrice.at < GLOAM_PRICE_MS) return gloamPrice.usd;
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${GLOAM_TOKEN}`, { signal: AbortSignal.timeout(6_000), cache: "no-store" });
    if (!res.ok) return null;
    const j = (await res.json()) as { pairs?: { chainId?: string; priceUsd?: string; liquidity?: { usd?: number }; baseToken?: { address?: string } }[] };
    const best = (j.pairs ?? [])
      .filter((p) => p.chainId === "robinhood" && p.baseToken?.address?.toLowerCase() === GLOAM_TOKEN.toLowerCase() && (p.liquidity?.usd ?? 0) >= GLOAM_MIN_LIQUIDITY_USD)
      .sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
    const usd = Number(best?.priceUsd);
    if (!Number.isFinite(usd) || usd <= 0) return null;
    gloamPrice = { usd, at: Date.now() };
    return usd;
  } catch {
    return null;
  }
}

/** A token the desk takes on a chain, with its dollar price (null when nothing prices it now). */
export async function deskToken(
  chainId: number,
  asset: Address
): Promise<{ symbol: string; decimals: number; stable: boolean; usd: number | null } | { problem: string }> {
  const a = asset.toLowerCase();
  const native = a === zeroAddress;
  const t = native ? (supportsNativeShield(chainId) ? nativeTokenFor(chainId) : null) : shieldTokensFor(chainId).find((x) => x.address.toLowerCase() === a) ?? null;
  if (!t) return { problem: "That token can't pay for a name on this network." };
  const stable = isDollarStable(t);
  if (stable) return { symbol: t.symbol, decimals: t.decimals, stable, usd: 1 };
  let usd: number | null = null;
  if (native) usd = chainId === 56 ? await loadBnbUsd() : nativeTokenFor(chainId).symbol === "HYPE" ? await loadHypeUsd() : await loadEthUsd();
  else if (chainId === 4663 && a === GLOAM_TOKEN.toLowerCase()) usd = await deskGloamUsd();
  else usd = (await loadTokenMarks().catch(() => ({}) as Record<string, number>))[a] ?? null;
  return { symbol: t.symbol, decimals: t.decimals, stable, usd };
}

// ---------------------------------------------------------------- the deps

function deskLog(event: string, data: Record<string, unknown>) {
  console.log(event, JSON.stringify(data));
}

let storeCache: { key: Buffer; store: DeskStore } | null = null;
function storeFor(cfg: DeskConfig): DeskStore {
  if (!storeCache || !storeCache.key.equals(cfg.sealKey)) storeCache = { key: cfg.sealKey, store: redisDeskStore(cfg.sealKey) };
  return storeCache.store;
}

export async function deskDeps(cfg: DeskConfig): Promise<DeskDeps> {
  const nets = await deskNetworks();
  const isPqTag = (t: string) => isPostQuantumAddress(t);
  return {
    store: storeFor(cfg),
    chain: realChain(cfg),
    names: rhNames(cfg, isPqTag),
    now: () => Date.now(),
    vaults: () => nets.flatMap(deskVaultsOf),
    refundFloor: async (chainId, asset) => {
      const t = await deskToken(chainId, asset);
      return "problem" in t ? null : refundFloorWei(t.usd, t.decimals, t.stable);
    },
    payoutTo: cfg.payoutTo,
    dailyCap: cfg.dailyCap,
    countFee: async (q, v, hash, feeWei) => {
      if (!q.partner) return;
      const [{ getPartner }, { settleFeeAfterSend }] = await Promise.all([import("./partners"), import("./partnerFees")]);
      const partner = await getPartner(q.partner.id);
      if (!partner) return;
      await settleFeeAfterSend({
        partner,
        net: await netFor(v),
        hash,
        fee: { kind: "private_payment", asset: q.asset, amount: feeWei },
        source: q.partner.source,
        quoted: { amount: feeWei, usd: q.feeUsd },
      });
    },
    isPqTag,
    log: deskLog,
  };
}

/** One pass of the desk: scan every chain, move every payment on. */
export async function runNamesDesk(): Promise<RunReport | { off: string[] }> {
  const c = deskConfig();
  if (!c.ok) return { off: c.missing };
  return runDesk(await deskDeps(c.config));
}

// ---------------------------------------------------------------- quotes

export type QuoteInput = {
  name: unknown;
  years: unknown;
  tag: unknown;
  holder: unknown;
  chainId: unknown;
  asset: unknown;
};

/** The partner's share on a quote: their flat fee per private payment, when they can take one on this network. */
export function quotePartnerFor(partner: Pick<Partner, "id" | "fees" | "feeTo" | "approvedName">, net: GloamNetwork, source: QuotePartner["source"]): (QuotePartner & { feeCents: number }) | null {
  const feeTo = feeAddressFor(partner.feeTo, net);
  if (!partner.approvedName || !feeTo || !net.payMemo || partner.fees.privatePaymentCents <= 0) return null;
  return { id: partner.id, source, feeTo, feeCents: partner.fees.privatePaymentCents };
}

/** Checks a quote request's fields; throws QuoteRefused with a plain reason. */
export async function readQuoteInput(raw: QuoteInput, cfg: DeskConfig): Promise<{ name: string; years: number; tag: string; holder: Address; net: GloamNetwork; asset: Address }> {
  const name = typeof raw.name === "string" ? raw.name.trim().replace(/^@/, "").toLowerCase() : "";
  const problem = nameProblem(name);
  if (!name || problem || !isValidName(name)) throw new QuoteRefused(problem ?? "Pick a name of 3 to 20 letters, numbers or underscores.", 400, "bad_name");
  const years = Number(raw.years);
  if (!(NAME_YEARS as readonly number[]).includes(years)) throw new QuoteRefused(`Pick ${NAME_YEARS.join(", ")} years.`, 400, "bad_years");
  const tag = typeof raw.tag === "string" ? raw.tag.trim() : "";
  if (!isValidReceiveTag(tag) || !receiveTagPoint(tag)) throw new QuoteRefused("That is not a whole Gloam address.", 400, "bad_tag");
  if (tag === cfg.payTo) throw new QuoteRefused("That is not a whole Gloam address.", 400, "bad_tag");
  if (typeof raw.holder !== "string" || !isAddress(raw.holder) || raw.holder.toLowerCase() === zeroAddress) {
    throw new QuoteRefused("Sign in with the wallet that will hold the name.", 400, "bad_holder");
  }
  const holder = getAddress(raw.holder);
  if (holder.toLowerCase() === cfg.wallet.address.toLowerCase()) throw new QuoteRefused("That wallet can't hold a name.", 400, "bad_holder");
  const chainId = Number(raw.chainId);
  const net = (await deskNetworks()).find((n) => n.chainId === chainId);
  if (!net) throw new QuoteRefused("Names can't be paid for on that network yet.", 400, "network");
  if (typeof raw.asset !== "string" || !isAddress(raw.asset)) throw new QuoteRefused("Pick a token to pay with.", 400, "token");
  return { name, years, tag, holder, net, asset: getAddress(raw.asset) };
}

/** Makes a quote for a checked request. */
export async function makeNameQuote(
  cfg: DeskConfig,
  input: { name: string; years: number; tag: string; holder: Address; net: GloamNetwork; asset: Address },
  partner: (QuotePartner & { feeCents: number }) | null
) {
  const d = await deskDeps(cfg);
  const q = await createQuote(
    {
      store: d.store,
      names: d.names,
      now: d.now,
      gloamUsd: deskGloamUsd,
      token: deskToken,
      vaultsOn: (chainId) => d.vaults().filter((v) => v.chainId === chainId),
      head: (v) => d.chain.head(v),
    },
    { name: input.name, years: input.years, tag: input.tag, holder: input.holder, chainId: input.net.chainId, asset: input.asset, partner }
  );
  return quoteView(q, cfg.payTo, "open", null);
}

/** A quote as the card and the API show it, or null when there is no such quote. */
export async function readNameQuote(cfg: DeskConfig, id: string) {
  const store = storeFor(cfg);
  const q = await store.getQuote(id);
  if (!q) return null;
  const { state, registeredAt } = await quoteState(store, q, Date.now());
  return quoteView(q, cfg.payTo, state, registeredAt);
}

export type { QuoteRecord };
export { QuoteRefused };
