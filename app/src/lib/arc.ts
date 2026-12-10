/**
 * Arc in the app: Circle's stablecoin L1, mainnet, chain id 5042, blocks about
 * every 0.51 s, gas paid in USDC. An account's USDC is one balance read two
 * ways: natively (18 decimals) and through the ERC-20 at 0x3600...0000 (6). The
 * vault lists it once, through the ERC-20, and never as the native coin.
 *
 * Arc is born post-quantum: its one vault checks hash-based proofs, like every
 * other EVM mainnet's new vault, with no older Groth16 vault and no move router
 * (lib/pqVaults withPqVault gives it proofSystem "pq" whatever
 * NEXT_PUBLIC_PQ_VAULTS says). A cash out or private send too large for one
 * transaction goes through GloamProofStage in parts (131,072 bytes, Arc's
 * transaction pool limit). Runbook: DEPLOY-ARC.md.
 *
 * OFF by default, like BNB Chain before its launch: it shows only when
 * NEXT_PUBLIC_ARC_ENABLED is "1" (or "true", "on", "yes") AND its pool is in
 * (packages/sdk/src/arc.ts, written by contracts/arc-mainnet-after-deploy.sh,
 * or NEXT_PUBLIC_ARC_POOL and NEXT_PUBLIC_ARC_DEPLOY_BLOCK). A preview build or
 * a missing variable leaves it hidden. Off, or with the pool missing, Arc does
 * not exist anywhere: the app, the API, the relay, the bridge, cross-chain cash
 * outs, the remote MCP, Glim and proofs act as if it were not there. On, a value
 * that is in but wrong fails the build instead of quietly pointing money
 * somewhere else.
 *
 *   NEXT_PUBLIC_ARC_ENABLED            "1" turns it on; unset or anything else: off
 *   NEXT_PUBLIC_ARC_POOL               the vault, from the deploy (overrides the SDK file)
 *   NEXT_PUBLIC_ARC_DEPLOY_BLOCK       its deploy block
 *   NEXT_PUBLIC_ARC_PAY_MEMO           the memo board, optional
 *   NEXT_PUBLIC_ARC_PAY_MEMO_BLOCK     its deploy block
 *   NEXT_PUBLIC_ARC_LOG_RANGE          largest eth_getLogs range the RPC takes, default 9,999
 *   NEXT_PUBLIC_ARC_LIVE_SINCE         the day it went live, as the copy writes dates; required with the flag
 *
 * Server only (never NEXT_PUBLIC_):
 *   GLOAM_RPC_URL_5042                 recommended: a keyed Arc RPC for the relay, the leaf list,
 *                                      stats and proofs (lib/serverRpc). Arc's public RPC keeps every
 *                                      log, so the server runs without it, on the public RPC.
 *   GLOAM_RELAY_HOURLY_SPEND_5042      USDC the relay may spend on gas an hour, default 25
 *   GLOAM_RELAY_MAX_GAS_GWEI_5042      the relay's gas price ceiling, default 100 gwei ("off" for none)
 *
 * NEXT_PUBLIC_ variables are written into the build, so each is named in full
 * below (Next only inlines process.env.NEXT_PUBLIC_X written out like that).
 */
import { ARC_LOG_RANGE_DEFAULT, ARC_MAINNET, ARC_MAINNET_CHAIN_ID, checkArcMainnet, type ArcMainnet, type ArcMainnetInput } from "@gloamtrade/sdk";

/**
 * NEXT_PUBLIC_ARC_ENABLED read as the switch: on only for "1", "true", "on" or
 * "yes" (any case). Unset, empty or anything else is off. csp.config.mjs reads
 * the variable by the same rule.
 */
export function arcFlagFrom(raw: string | undefined): boolean {
  return /^(1|true|on|yes)$/i.test((raw ?? "").trim());
}

/** The flag on its own, values or not. */
export const ARC_FLAG = arcFlagFrom(process.env.NEXT_PUBLIC_ARC_ENABLED);

const text = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

function blockFrom(v: string | undefined, fallback: bigint | null): bigint | null {
  const t = text(v);
  if (t === null) return fallback;
  try {
    return BigInt(t);
  } catch {
    // Not a number: checkArcMainnet refuses -1 as a deploy block.
    return BigInt(-1);
  }
}

/** The SDK's values with any NEXT_PUBLIC_ARC_* set on top. */
export function arcInput(): ArcMainnetInput {
  const sdk = ARC_MAINNET;
  return {
    ...sdk,
    pool: (text(process.env.NEXT_PUBLIC_ARC_POOL) as `0x${string}` | null) ?? sdk.pool,
    deployBlock: blockFrom(process.env.NEXT_PUBLIC_ARC_DEPLOY_BLOCK, sdk.deployBlock),
    payMemo: (text(process.env.NEXT_PUBLIC_ARC_PAY_MEMO) as `0x${string}` | null) ?? sdk.payMemo,
    payMemoBlock: blockFrom(process.env.NEXT_PUBLIC_ARC_PAY_MEMO_BLOCK, sdk.payMemoBlock),
  };
}

/**
 * Arc as the app runs it: null while the flag is off or the pool is not in.
 * Throws on a wrong value only while the flag is on.
 */
export const ARC: ArcMainnet | null = ARC_FLAG ? checkArcMainnet(arcInput(), "Arc (NEXT_PUBLIC_ARC_* or packages/sdk/src/arc.ts)") : null;

/** Arc is on in this build: the flag and the pool. */
export const ARC_ENABLED = ARC !== null;

/** Arc's chain id, 5042. Its vault checks post-quantum proofs; a shareable proof for it (funds, payment) uses the final keys. */
export const ARC_CHAIN_ID = ARC_MAINNET_CHAIN_ID;

/** USDC's ERC-20 view on Arc (6 decimals), the vault's one asset there. */
export const ARC_USDC = ARC_MAINNET.usdc;

/** True for chain 5042 while Arc is on. */
export function isArcChainId(chainId: unknown): boolean {
  return ARC !== null && Number(chainId) === ARC.chainId;
}

/** Largest eth_getLogs range Arc's RPC takes (rpc.mainnet.arc.io refuses a span of 10,000). */
export const ARC_LOG_RANGE: bigint = (() => {
  const t = text(process.env.NEXT_PUBLIC_ARC_LOG_RANGE);
  const n = t === null ? ARC_LOG_RANGE_DEFAULT : Number(t);
  return Number.isSafeInteger(n) && n >= 100 ? BigInt(n) : BigInt(ARC_LOG_RANGE_DEFAULT);
})();

/**
 * The day Arc went live, written the way the copy writes dates ("9 December
 * 2026"). Set with the flag on launch day; with Arc on and no date the build
 * fails, so no page ever says "live since" with nothing after it.
 */
export const ARC_LIVE_SINCE: string = (() => {
  const t = text(process.env.NEXT_PUBLIC_ARC_LIVE_SINCE);
  if (t) return t;
  if (ARC) throw new Error("Arc is on: set NEXT_PUBLIC_ARC_LIVE_SINCE to the day it went live, for example \"9 December 2026\"");
  return "";
})();

/** Arc's gas price while it is unread: 40 gwei of USDC, above the 20 gwei base fee and 25 gwei price read on 2 Dec 2026. */
export const ARC_GAS_PRICE_FALLBACK = 40_000_000_000n;
