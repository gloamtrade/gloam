/**
 * Arc (Circle's stablecoin L1) mainnet: the one place its values live, for the
 * SDK, the MCP server and the app (which can also take them from
 * NEXT_PUBLIC_ARC_* at build time, app/src/lib/arc.ts).
 *
 * Arc is an EVM L1, chain id 5042 (0x13b2), blocks about every 0.51 s, with no
 * public mempool. Its gas coin is USDC. An account's USDC is one balance read
 * two ways: natively with 18 decimals, and through the ERC-20 at
 * 0x3600000000000000000000000000000000000000 with 6 (symbol USDC, Circle's
 * FiatToken proxy, version "2", with permit). Checked on chain on 2 December 2026.
 *
 * The vault lists USDC once, through that ERC-20, and never the native coin
 * (contracts/script/DeployArcMainnet.s.sol refuses it), so a shield is always
 * an ERC-20 deposit and nativeShield is off. Its owner is VaultOwnerGuardArc,
 * which has no sweepStrayNative: on Arc the vault's native balance is the USDC
 * that backs its notes.
 *
 * Arc is born post-quantum (src/pq.ts isPqOnlyChain): its one vault checks
 * hash-based proofs (pq-core's verifiers, the same as every other EVM mainnet's
 * new vault), with no older Groth16 vault and no move router. PQ_VAULTS[5042]
 * is this file's pool, so pqNetwork() and proofSystemOf() say "pq" for it. A
 * cash out or private send too large for one transaction goes through
 * GloamProofStage in parts (src/proofStage.ts: 131,072 bytes, Arc's transaction
 * pool limit). Shareable proofs (funds, payment, payroll total) stay Groth16 on
 * the ceremony's final keys, as on every chain.
 *
 * Until the pool and its deploy block are in, Arc does not exist for the SDK:
 * arcMainnetConfig() returns null, gloamNetworks() leaves it out, and the
 * builders refuse chain 5042 instead of guessing a pool.
 *
 * Logs: https://rpc.mainnet.arc.io keeps every log and takes eth_getLogs over
 * at most 10,000 blocks (a 10,000-block span is refused, 9,999 works; measured
 * 2 December 2026). dRPC's public endpoint answers state but takes log ranges
 * of at most 100 blocks, so it is not listed. A keyed RPC goes in the app's env
 * (GLOAM_RPC_URL_5042 on the server, NEXT_PUBLIC_ARC_RPC_URL in the browser),
 * never in this file.
 *
 * FILLED IN AFTER THE DEPLOY (DEPLOY-ARC.md): pool, deployBlock, payMemo and
 * payMemoBlock, by contracts/arc-mainnet-after-deploy.sh, which reads them
 * from the deploy. Write the blocks as bigints (123n). Keep each field on its
 * own line: the after-deploy script finds them by their text.
 */
import type { Address } from "viem";
import { redactRpcUrl } from "./elysium.js";

/** One token the Arc vault lists, with the decimals read on chain. */
export interface ArcToken {
  address: Address;
  decimals: number;
}

export interface ArcMainnetInput {
  /** Arc mainnet's chain id: 5042. */
  chainId: number;
  /** Public RPCs, in order; the first answers eth_getLogs. No API key. */
  rpcUrls: readonly string[];
  /** The block explorer's base URL, without a trailing slash. */
  explorerUrl: string;
  /** USDC through its ERC-20 view, 6 decimals: the only asset the vault lists. */
  usdc: ArcToken;
  /** ShieldPoolPayments on Arc, its post-quantum vault, from the deploy. */
  pool: Address | null;
  /** Block the pool's deploy transaction landed in. */
  deployBlock: bigint | null;
  /** The payment-message board (GloamPayMemo), if deployed. */
  payMemo: Address | null;
  /** Block the board's deploy transaction landed in. */
  payMemoBlock: bigint | null;
}

export const ARC_MAINNET: ArcMainnetInput = {
  chainId: 5042,
  rpcUrls: ["https://rpc.mainnet.arc.io"],
  explorerUrl: "https://explorer.arc.io",
  usdc: { address: "0x3600000000000000000000000000000000000000", decimals: 6 },
  pool: null,
  deployBlock: null,
  payMemo: null,
  payMemoBlock: null,
};

/** Arc mainnet's chain id (0x13b2). */
export const ARC_MAINNET_CHAIN_ID = 5042;

/** Arc's testnet. Gloam has no vault there; never taken for mainnet. */
export const ARC_TESTNET_CHAIN_ID = 5042002;

/** USDC, Arc's gas coin, as the chain counts it natively (18 decimals). The vault never lists it this way. */
export const ARC_NATIVE_CURRENCY = { name: "USDC", symbol: "USDC", decimals: 18 } as const;

/** Multicall3, at its usual address on Arc (checked on chain 2 December 2026). */
export const ARC_MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

/** Blocks per eth_getLogs https://rpc.mainnet.arc.io takes (10,000 is refused with -32012). */
export const ARC_LOG_RANGE_DEFAULT = 9_999;

/** Chain ids Gloam already runs on, mainnet and testnet: none of them can be Arc. */
const OTHER_GLOAM_CHAIN_IDS = new Set([1, 56, 4663, 4217, 8453, 99901, 46630, 42431, 84532, 11155111, 99801]);

/** Arc mainnet with every value in and checked. */
export interface ArcMainnet {
  chainId: number;
  rpcUrls: readonly string[];
  explorerUrl: string;
  usdc: ArcToken;
  pool: Address;
  deployBlock: bigint;
  payMemo: { address: Address; deployBlock: bigint } | null;
}

const isAddress = (v: unknown): v is Address => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) && !/^0x0{40}$/.test(v);
const isHttpsUrl = (v: unknown): v is string => typeof v === "string" && /^https:\/\/[^\s/]+[^\s]*$/.test(v);

/**
 * Checks a set of Arc values. Returns null while the pool or its block is
 * missing; throws on a value that is in but wrong (another chain's id, the
 * testnet's, an RPC that is not https, a USDC that is not 0x3600...0000 with 6
 * decimals), so a typo fails loudly instead of pointing money at the wrong
 * chain or contract.
 */
export function checkArcMainnet(input: ArcMainnetInput, name = "ARC_MAINNET"): ArcMainnet | null {
  const { chainId, rpcUrls, explorerUrl, pool, deployBlock, payMemo, payMemoBlock } = input;
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error(`${name}.chainId is not a chain id: ${chainId}`);
  if (chainId === ARC_TESTNET_CHAIN_ID) throw new Error(`${name}.chainId is ${chainId}, Arc's testnet, not its mainnet`);
  if (OTHER_GLOAM_CHAIN_IDS.has(chainId)) throw new Error(`${name}.chainId is ${chainId}, another chain Gloam runs on`);
  if (chainId !== ARC_MAINNET_CHAIN_ID) throw new Error(`${name}.chainId must be ${ARC_MAINNET_CHAIN_ID}, Arc mainnet's, got ${chainId}`);
  if (!Array.isArray(rpcUrls) || rpcUrls.length === 0) throw new Error(`${name}.rpcUrls must list at least one RPC`);
  for (const u of rpcUrls) if (!isHttpsUrl(u)) throw new Error(`${name}.rpcUrls must be https URLs, got ${u}`);
  if (!isHttpsUrl(explorerUrl)) throw new Error(`${name}.explorerUrl must be an https URL, got ${explorerUrl}`);
  const usdc = input.usdc;
  if (!usdc || usdc.address?.toLowerCase() !== "0x3600000000000000000000000000000000000000") {
    throw new Error(`${name}.usdc.address must be USDC's ERC-20 on Arc, 0x3600000000000000000000000000000000000000, got ${usdc?.address}`);
  }
  if (usdc.decimals !== 6) throw new Error(`${name}.usdc.decimals must be 6 (USDC's ERC-20 view; the native coin's 18 is never used for the vault), got ${usdc.decimals}`);
  if (pool === null || deployBlock === null) return null;
  if (!isAddress(pool)) throw new Error(`${name}.pool is not a pool address: ${pool}`);
  if (deployBlock <= 0n) throw new Error(`${name}.deployBlock must be the deploy block, got ${deployBlock}`);
  let memo: ArcMainnet["payMemo"] = null;
  if (payMemo !== null || payMemoBlock !== null) {
    if (!isAddress(payMemo)) throw new Error(`${name}.payMemo is not an address: ${payMemo}`);
    if (payMemoBlock === null || payMemoBlock <= 0n) throw new Error(`${name}.payMemoBlock must be the board's deploy block, got ${payMemoBlock}`);
    memo = { address: payMemo, deployBlock: payMemoBlock };
  }
  return {
    chainId,
    rpcUrls: [...rpcUrls],
    explorerUrl: explorerUrl.replace(/\/+$/, ""),
    usdc: { address: usdc.address, decimals: 6 },
    pool,
    deployBlock,
    payMemo: memo,
  };
}

/** This file is public and ships in the npm package: an RPC URL with an API key in it is refused. */
function noKeyInFile(input: ArcMainnetInput, name: string) {
  for (const u of input.rpcUrls) {
    if (redactRpcUrl(u) !== u) {
      throw new Error(`${name}.rpcUrls has an API key in it; put a keyed RPC in the app's NEXT_PUBLIC_ARC_RPC_URL or GLOAM_RPC_URL_5042, never in this file`);
    }
  }
}

/** Arc mainnet as filled in above, or null until its pool and deploy block are in. */
export function arcMainnetConfig(): ArcMainnet | null {
  noKeyInFile(ARC_MAINNET, "ARC_MAINNET");
  return checkArcMainnet(ARC_MAINNET);
}
