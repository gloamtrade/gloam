/**
 * A post-quantum cash out or private send from the person's own wallet, when its proof makes
 * it too large for one transaction (about 150 KB; nodes take 128 KiB, Robinhood Chain and
 * Elysium 95,000 bytes). The wallet first writes part of the proof on chain through
 * GloamProofStage (one confirmation, or two or three on Tempo, Robinhood Chain and Elysium),
 * then sends the rest with forward(), which puts the parts back before calling the vault.
 * The relay does the same on its side (lib/relay/server stagedSpend).
 *
 * stageWalletSpend sends the writes and returns what the last transaction calls, ready for
 * the caller's own writeContract (so its receipt tracking stays as it is), or null when the
 * call fits one transaction and goes to the vault as before.
 */
import { sendTransaction } from "wagmi/actions";
import type { Config } from "wagmi";
import { encodeFunctionData, type Address, type Hex, type PublicClient } from "viem";
import { PROOF_STAGE_ABI, PROOF_STAGE_NOT_READY_MESSAGE, proofStageReady, remainingWrites, stagePlan, writtenParts } from "@gloamtrade/sdk";
import { shieldPoolAbi } from "@/lib/shield";
import { padGasFor } from "@/lib/relay/txGasCap";
import { receiptPollMs } from "@/lib/receiptPoll";

export type VaultSpend =
  | { functionName: "unshield"; args: readonly [Hex, Hex, Hex, Address, Address, bigint] }
  | { functionName: "transfer"; args: readonly [Hex, Hex, Hex, readonly [Hex, Hex]] };

/** forward() on GloamProofStage, for writeContract / writeContractAsync. */
export type StagedForward = {
  address: Address;
  abi: typeof PROOF_STAGE_ABI;
  functionName: "forward";
  args: readonly [Address, Hex, bigint, readonly Address[]];
  gas: bigint;
};

/** The calldata a vault spend carries. */
export function vaultSpendData(spend: VaultSpend): Hex {
  return spend.functionName === "unshield"
    ? encodeFunctionData({ abi: shieldPoolAbi, functionName: "unshield", args: spend.args })
    : encodeFunctionData({ abi: shieldPoolAbi, functionName: "transfer", args: [spend.args[0], spend.args[1], spend.args[2], [spend.args[3][0], spend.args[3][1]]] });
}

/** Whether this spend must be sent in parts on `chainId`. */
export function needsStaging(chainId: number, pool: Address, spend: VaultSpend): boolean {
  return stagePlan(chainId, pool, vaultSpendData(spend)) !== null;
}

export async function stageWalletSpend(
  config: Config,
  opts: {
    chainId: number;
    pool: Address;
    spend: VaultSpend;
    account: Address;
    client: PublicClient;
    onStatus?: (s: string) => void;
  }
): Promise<StagedForward | null> {
  const { chainId, pool, spend, account, client, onStatus } = opts;
  const plan = stagePlan(chainId, pool, vaultSpendData(spend));
  if (!plan) return null;
  // both reads at once; GloamProofStage missing is still what is said first
  const [ready, written] = await Promise.all([
    proofStageReady(client, plan.stage),
    writtenParts(client, plan).then(
      (parts) => ({ parts }),
      (error: unknown) => ({ error })
    ),
  ]);
  if (!ready) throw new Error(PROOF_STAGE_NOT_READY_MESSAGE);
  if ("error" in written) throw written.error;
  const writes = remainingWrites(plan, written.parts);
  const steps = writes.length + 1;
  for (let k = 0; k < writes.length; k++) {
    onStatus?.(`Confirm step ${k + 1} of ${steps} in your wallet…`);
    const hash = await sendTransaction(config, { to: plan.stage, data: writes[k]!.data, chainId: chainId as never });
    onStatus?.(`Step ${k + 1} of ${steps} is landing…`);
    const r = await client.waitForTransactionReceipt({ hash, pollingInterval: receiptPollMs(chainId) });
    if (r.status !== "success") throw new Error("That step did not go through. Try again: what landed is kept.");
  }
  // estimated here, once the parts are on chain: a wallet's own estimate may read a node a block behind
  const est = await client.estimateGas({ account, to: plan.stage, data: plan.forward });
  onStatus?.(steps > 1 ? `Confirm step ${steps} of ${steps} in your wallet…` : "Confirm in your wallet…");
  return {
    address: plan.stage,
    abi: PROOF_STAGE_ABI,
    functionName: "forward",
    args: [plan.target, plan.data, BigInt(plan.at), plan.addresses],
    gas: padGasFor(chainId, est),
  };
}
