/**
 * The browser's MoveEnv (lib/vaultMove): reads over the network's own RPC, the
 * old vault's tree, Groth16 for the old note and the post-quantum prover for
 * the new one, the relay (or the wallet) to send, and this browser's note store.
 * The recording demo answers from its pretend chain (lib/demo).
 */
import { depositLimitProblem, readDepositLimit, VAULT_MOVE_ROUTER_ABI, type VaultMove } from "@gloamtrade/sdk";
import { zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { readDemo } from "./demoFlag";
import { demoLeafIndex } from "./demo/store";
import type { GloamNetwork } from "./networks";
import { oldVaultNetwork } from "./pqVaults";
import { proveShieldInBrowser, proveUnshieldInBrowser } from "./proveClient";
import { RelaySubmitError, relayFor, relayMove, relayPreferred, waitForTx } from "./relay/client";
import { publicClientFor } from "./rhClient";
import { assetDecimals, assetLabel, dropUnsentNote, gasFor, loadLocalNotes, saveLocalNote, shieldPoolAbi, updateLocalNote } from "./shield";
import { syncShieldTree } from "./treeSync";
import { MoveSendError, type MoveEnv } from "./vaultMove";
import { surelyNotSent } from "./walletErrors";

/** The router call's own work (the old vault's unshield, the new vault's insert); gasFor adds the post-quantum check. */
export const MOVE_GAS_LIMIT = 2_000_000n;

/** Relay codes after which the move may still have gone out. */
const RELAY_MAYBE_SENT = new Set(["maybe_sent", "rpc", "network", "error", "internal", "in_flight"]);

const FEE_ABI = [
  { type: "function", name: "withdrawFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "feeRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;

/** A wallet send of the router call (wagmi in the view); the relay is used when it is on. */
export type WalletMoveSend = (call: { to: Address; args: VaultMove["call"]["args"]; gas?: bigint }) => Promise<Hex>;

async function readBool(client: PublicClient, pool: Address, fn: "isSpent" | "commitmentSeen", arg: Hex): Promise<boolean> {
  return Boolean(await client.readContract({ address: pool, abi: shieldPoolAbi, functionName: fn, args: [arg] }));
}

/**
 * The old vault's cash-out fee as the move will pay it: withdrawFeeBps, or 0
 * when no fee recipient is set (the vault then keeps nothing). A vault from
 * before the fee answers neither: no fee.
 */
export async function readOldVaultFeeBps(client: PublicClient, pool: Address): Promise<number> {
  let bps: number;
  try {
    bps = Number(await client.readContract({ address: pool, abi: FEE_ABI, functionName: "withdrawFeeBps" }));
  } catch {
    return 0;
  }
  const to = (await client.readContract({ address: pool, abi: FEE_ABI, functionName: "feeRecipient" })) as Address;
  return to.toLowerCase() === zeroAddress ? 0 : bps;
}

export function appMoveEnv(net: GloamNetwork, owner: Address, walletSend?: WalletMoveSend): MoveEnv {
  const old = oldVaultNetwork(net);
  if (!old || !net.pool || !net.moveRouter) throw new Error("Moving is not open on this network yet.");
  const client = publicClientFor(net);
  const pool = net.pool;
  const demo = readDemo();
  return {
    net,
    owner,
    feeBps: () => (demo ? Promise.resolve(0) : readOldVaultFeeBps(client, old.pool!)),
    depositProblem: async (asset, amount) => {
      if (demo) return null;
      // unread: the relay's dry run (or the wallet's estimate) still refuses a move over the limit
      const limit = await readDepositLimit(client as unknown as Parameters<typeof readDepositLimit>[0], pool, asset).catch(() => null);
      return limit ? depositLimitProblem(limit, amount, net.label, assetLabel(asset), assetDecimals(asset)) : null;
    },
    oldTree: async () => {
      const tree = await syncShieldTree(client, old);
      if (!tree) throw new Error("Could not read the old vault. Try again.");
      return tree;
    },
    oldSpent: (nullifier) => (demo ? Promise.resolve(false) : readBool(client, old.pool!, "isSpent", nullifier)),
    newSeen: (commitment) =>
      demo ? Promise.resolve(demoLeafIndex(net.chainId, commitment) != null) : readBool(client, pool, "commitmentSeen", commitment),
    proveUnshield: (input) => proveUnshieldInBrowser(input, { system: "groth16" }),
    proveShield: (input) => proveShieldInBrowser(input, { system: "pq" }),
    send: async (move) => {
      const [unshieldProof, root, nullifier, asset, amount, newCommitment, newAmount, shieldProof] = move.call.args;
      const relay = demo || (relayPreferred() && Boolean((await relayFor(net.chainId).catch(() => null))?.enabled));
      if (relay || !walletSend) {
        try {
          return await relayMove({ chainId: net.chainId, unshieldProof, root, nullifier, asset, amount, newCommitment, newAmount, shieldProof });
        } catch (e) {
          const maybe = e instanceof RelaySubmitError ? RELAY_MAYBE_SENT.has(e.code) : true;
          throw new MoveSendError(e instanceof Error && e.message ? e.message : "Could not send this move. Try again.", maybe);
        }
      }
      try {
        return await walletSend({ to: move.call.to, args: move.call.args, gas: gasFor(net.chainId, MOVE_GAS_LIMIT) });
      } catch (e) {
        throw new MoveSendError(
          surelyNotSent(e) ? "Not sent. Nothing moved. Try again." : "It may have been sent. Check again in a minute.",
          !surelyNotSent(e)
        );
      }
    },
    wait: (hash) => waitForTx(hash, 180_000, client),
    notes: () => loadLocalNotes(undefined, net),
    save: saveLocalNote,
    update: updateLocalNote,
    drop: dropUnsentNote,
    now: () => Date.now(),
  };
}

export { VAULT_MOVE_ROUTER_ABI };
