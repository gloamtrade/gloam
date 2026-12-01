/**
 * Opening a payment found on the payment-message board (incoming.ts), the way
 * gloam.trade's auto-receive does (app/src/lib/autoReceive.ts): the money engine
 * checks that the code's secret, amount and asset open exactly the commitment
 * the board names, the vault holds it (commitmentSeen, already read) and hasn't
 * seen it spent (isSpent). Only then is it kept as a note, with the web's id
 * (imp-rx-<commitment>), so the phone and the web save it as one note.
 *
 * Like on the web, the payer made this note's secret, so it counts in the
 * balance now and is secured (moved to a note only this account knows) by the
 * claim sweep, which comes with private sending.
 */
import type { Hex, PublicClient } from 'viem';

import { MONEY_NETWORKS } from './config';
import { clientFor } from './deposit';
import type { Incoming } from './incoming';
import type { PhoneNote } from './vault/seal';

const spentAbi = [
  { type: 'function', name: 'isSpent', stateMutability: 'view', inputs: [{ name: 'nullifier', type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;

export type OpenEngine = { openNote: (secret: string, amountWei: bigint, asset: string) => Promise<{ commitment: Hex; nullifier: Hex }> };

/** The web's id for a payment that landed here: the same for every pass and device. */
export const receivedNoteId = (commitment: string) => `imp-rx-${commitment.toLowerCase()}`;

const sameWord = (a: string, b: string) => {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};

/**
 * The note for an incoming payment, or null when it doesn't check out (no
 * secret, a code that doesn't open the commitment, a zero amount, or already
 * spent). `wallet` is the Gloam wallet, as the web's `from`.
 */
export async function openIncomingPayment(
  item: Incoming,
  wallet: string,
  engine: OpenEngine,
  opts: { client?: PublicClient; now?: number } = {},
): Promise<PhoneNote | null> {
  if (!item.secret) return null;
  let amount: bigint;
  try {
    amount = BigInt(item.amountWei);
  } catch {
    return null;
  }
  if (amount <= 0n) return null;
  const opened = await engine.openNote(item.secret, amount, item.asset);
  if (!sameWord(opened.commitment, item.commitment)) return null;
  const net = MONEY_NETWORKS.find((n) => n.chainId === item.chainId);
  if (!net || net.pool.toLowerCase() !== item.pool.toLowerCase()) return null;
  const client = opts.client ?? clientFor(net);
  const spent = await client.readContract({ address: net.pool, abi: spentAbi, functionName: 'isSpent', args: [opened.nullifier] });
  if (spent) return null;
  const commitment = opened.commitment.toLowerCase();
  return {
    id: receivedNoteId(commitment),
    chainId: net.chainId,
    pool: net.pool,
    asset: item.asset,
    amountWei: amount.toString(),
    commitment,
    secret: item.secret,
    nullifier: opened.nullifier,
    bound: true,
    scheme: 'poseidon',
    from: wallet,
    createdAt: opts.now ?? Date.now(),
    status: 'open',
    source: 'local',
    unfunded: false,
    ...(item.note ? { note: item.note } : {}),
  };
}
