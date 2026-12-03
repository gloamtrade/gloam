/**
 * Whether an account is empty enough to delete (Settings, Delete account), and
 * the deletion's own clean-up.
 *
 * Deleting the account deletes the Gloam wallet's keys at Turnkey for good, so
 * the app refuses while it can see anything left:
 *   - a private note, in the backup or on this phone, the vault doesn't show spent
 *     (money waiting to land and refunds held at an escrow count too);
 *   - money the Gloam wallet holds publicly, on any network the app lists;
 *   - a payment on its way, or a bring-in still open.
 * A read that fails stops it too: "couldn't check" never counts as "empty".
 *
 * Under a cent is dust: it can't be cashed out, and it doesn't stop a deletion.
 * An amount with no price, or a token the app doesn't know, does.
 *
 * What the phone can't see (Solana and Starknet balances, and money a browser
 * keeps on gloam.trade with no backup) is said in the confirm step instead.
 *
 * Read only, apart from `forgetAccount`, which runs after Turnkey has deleted
 * the account. Nothing here signs a transaction or sends.
 */
import { createPublicClient, erc20Abi, fallback, formatUnits, http, type Hex } from 'viem';

import { spendable, tokenOf, usdOf, pricesFor } from './balance';
import { MONEY_NETWORKS, GLOAM_ORIGIN, type MoneyNetwork, type MoneyToken } from './config';
import { passkeyKeys } from './passkey';
import { fetchBackup, keysFromSecret, openBackup, recoveryMessageV2, secretFromSignature, type RecoveryKeys } from './recovery';
import { combineNotes, createNoteStore, type BlobStore } from './vault/notes';
import type { PhoneNote } from './vault/seal';

/** One thing still in the account, as Settings lists it. */
export type Left = {
  kind: 'private' | 'wallet' | 'arriving' | 'bring-in';
  /** "USDC", or null for a token the app doesn't know. */
  symbol: string | null;
  network: string | null;
  /** The amount as people read it ("12.4"), or null where there is none to show. */
  amount: string | null;
};

export type FundsCheck =
  | { kind: 'empty'; backup: Pick<RecoveryKeys, 'id' | 'write'> | null }
  | { kind: 'left'; left: Left[] }
  | { kind: 'unread' };

/** What the check reads, so the decision can be tested without a network. Every read throws when it can't answer. */
export type FundsReads = {
  /** The backup's notes, or null when the account has no backup. */
  backupNotes: () => Promise<PhoneNote[] | null>;
  /** The notes this phone keeps for the account. */
  phoneNotes: () => Promise<PhoneNote[]>;
  /** Whether the vault shows this nullifier spent. */
  isSpent: (net: MoneyNetwork, nullifier: Hex) => Promise<boolean>;
  /** What the Gloam wallet holds of a token, publicly. */
  walletBalance: (net: MoneyNetwork, token: MoneyToken) => Promise<bigint>;
  prices: () => Promise<Record<string, number>>;
  /** Payments on their way to the account, not opened yet. */
  arriving: () => Promise<number>;
  /** Whether a bring-in from another chain is still open. */
  bringInOpen: () => Promise<boolean>;
};

/** Under a cent: dust, not money left. */
const DUST_USD = 0.01;

const NATIVE = '0x0000000000000000000000000000000000000000';
const isNative = (t: MoneyToken) => t.address.toLowerCase() === NATIVE;

/** Every token a network lists: its stablecoins, then the ones priced at market (gas coin included). */
const tokensOf = (net: MoneyNetwork): MoneyToken[] => [...net.stables, ...net.priced];

function shown(wei: bigint, decimals: number): string {
  const [whole, frac = ''] = formatUnits(wei, decimals).split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}

/**
 * Whether there is money left: the decision, from reads that already answered.
 * A note counts when it holds money (spendable), isn't shown spent, and is on a
 * network the app lists; a note on a chain the app doesn't run (an old testnet)
 * is not money.
 */
export async function fundsLeft(reads: FundsReads): Promise<{ kind: 'empty' } | { kind: 'left'; left: Left[] } | { kind: 'unread' }> {
  try {
    const [backup, phone, prices, arriving, bringIn] = await Promise.all([reads.backupNotes(), reads.phoneNotes(), reads.prices(), reads.arriving(), reads.bringInOpen()]);
    const left: Left[] = [];

    const known = new Set(MONEY_NETWORKS.map((n) => n.chainId));
    const notes = combineNotes(backup ?? [], phone).filter((n) => spendable(n) && known.has(n.chainId));

    // Private: per network and token, notes the vault doesn't show spent.
    const priv = await Promise.all(
      MONEY_NETWORKS.map(async (net) => {
        const here = notes.filter((n) => n.chainId === net.chainId);
        if (!here.length) return [] as Left[];
        // Each note is read from its own vault: one made in an older pool is still checked, not assumed.
        const spent = await Promise.all(
          here.map((n) => (n.nullifier && n.nullifier !== '0x' ? reads.isSpent({ ...net, pool: n.pool as `0x${string}` }, n.nullifier as Hex) : Promise.resolve(false))),
        );
        const live = here.filter((_, i) => !spent[i]);
        const out: Left[] = [];
        const byAsset = new Map<string, bigint>();
        for (const n of live) byAsset.set(n.asset.toLowerCase(), (byAsset.get(n.asset.toLowerCase()) ?? 0n) + BigInt(n.amountWei));
        for (const [asset, wei] of byAsset) {
          if (wei <= 0n) continue;
          const t = tokenOf(net, asset);
          const value = usdOf(net, asset, wei, prices);
          if (value && value.usd < DUST_USD) continue;
          out.push({ kind: 'private', symbol: t?.token.symbol ?? null, network: net.name, amount: t ? shown(wei, t.token.decimals) : null });
        }
        return out;
      }),
    );
    left.push(...priv.flat());

    // Public: what the Gloam wallet itself holds, on every network.
    const pub = await Promise.all(
      MONEY_NETWORKS.map(async (net) => {
        const tokens = tokensOf(net);
        const got = await Promise.all(tokens.map((t) => reads.walletBalance(net, t)));
        const out: Left[] = [];
        tokens.forEach((t, i) => {
          const wei = got[i];
          if (wei <= 0n) return;
          const value = usdOf(net, t.address, wei, prices);
          if (value && value.usd < DUST_USD) return;
          out.push({ kind: 'wallet', symbol: t.symbol, network: net.name, amount: shown(wei, t.decimals) });
        });
        return out;
      }),
    );
    left.push(...pub.flat());

    if (arriving > 0) left.push({ kind: 'arriving', symbol: null, network: null, amount: null });
    if (bringIn) left.push({ kind: 'bring-in', symbol: null, network: null, amount: null });

    return left.length ? { kind: 'left', left } : { kind: 'empty' };
  } catch {
    return { kind: 'unread' };
  }
}

function client(net: MoneyNetwork) {
  return createPublicClient({ transport: fallback(net.rpc.map((u) => http(u, { timeout: 12_000, retryCount: 2 }))) });
}

const isSpentAbi = [
  { type: 'function', name: 'isSpent', stateMutability: 'view', inputs: [{ name: 'nullifier', type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;

/** Notes sealed under a key this phone no longer has can't be opened by anyone: they are not money left. */
const KEY_GONE = /key is gone/i;

/**
 * The live check for a signed-in account. The backup key comes from the same
 * wallet signature the balance uses (no prompt with a Gloam wallet), and is
 * kept so the deletion can remove the backup too.
 */
export async function checkAccountFunds(p: {
  address: `0x${string}`;
  sign: (message: string) => Promise<{ r: string; s: string }>;
  arriving: number;
  bringInOpen: () => Promise<boolean>;
}): Promise<FundsCheck> {
  let keys: RecoveryKeys;
  try {
    // The backup the balance opens: a passkey's this phone keeps, else the wallet signature's.
    const kept = await passkeyKeys.get(p.address);
    const viaPasskey = kept ? keysFromSecret(kept) : null;
    if (viaPasskey && (await fetchBackup(viaPasskey.id))) keys = viaPasskey;
    else {
      const sig = await p.sign(recoveryMessageV2(p.address));
      keys = keysFromSecret(secretFromSignature(sig.r, sig.s));
    }
  } catch {
    return { kind: 'unread' };
  }
  let hasBackup = false;
  const store = createNoteStore(p.address);
  const verdict = await fundsLeft({
    backupNotes: async () => {
      const remote = await fetchBackup(keys.id);
      hasBackup = remote !== null;
      return remote ? openBackup(keys, remote.c).notes : null;
    },
    phoneNotes: () => store.list().catch((e: unknown) => (e instanceof Error && KEY_GONE.test(e.message) ? [] : Promise.reject(e))),
    isSpent: (net, nullifier) => client(net).readContract({ address: net.pool, abi: isSpentAbi, functionName: 'isSpent', args: [nullifier] }),
    walletBalance: (net, t) =>
      isNative(t) ? client(net).getBalance({ address: p.address }) : client(net).readContract({ address: t.address, abi: erc20Abi, functionName: 'balanceOf', args: [p.address] }),
    prices: () => pricesFor(),
    arriving: async () => p.arriving,
    bringInOpen: p.bringInOpen,
  });
  if (verdict.kind !== 'empty') return verdict;
  return { kind: 'empty', backup: hasBackup ? { id: keys.id, write: keys.write } : null };
}

/** Removes the account's encrypted backup from gloam.trade, whichever key opened it; the funds check found nothing left in it. */
export async function deleteBackupOnServer(b: Pick<RecoveryKeys, 'id' | 'write'>, get: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await get(`${GLOAM_ORIGIN}/api/recovery`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ id: b.id, write: b.write }),
    });
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

/** Every key this app keeps on the phone, so a deletion can find the account's own. */
type Keys = BlobStore & { all: () => Promise<readonly string[]> };

/** Keys that belong to whoever is signed in, not to the phone. */
export const ACCOUNT_KEYS = ['gloam.people.v1', 'gloam.bridge.open'] as const;
const NOTES_SLOT = 'gloam.phone-notes.v1:';

/**
 * The phone's copy of a deleted account: its sealed notes, its people, an open
 * bring-in. The notes key is the phone's, shared by every account signed in
 * here, so it goes only when no other account's notes remain.
 */
export async function forgetAccount(address: string, store: Keys, clearNotesKey: () => Promise<void>): Promise<void> {
  await store.remove(`${NOTES_SLOT}${address.toLowerCase()}`);
  for (const k of ACCOUNT_KEYS) await store.remove(k);
  const rest = await store.all();
  if (!rest.some((k) => k.startsWith(NOTES_SLOT))) await clearNotesKey();
}
