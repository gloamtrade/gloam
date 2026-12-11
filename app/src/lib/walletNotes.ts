/**
 * Wallet notes: your wallet is your backup (NEXT_PUBLIC_WALLET_NOTES, off by
 * default).
 *
 * Off, every note secret and receive key is drawn at random and kept in this
 * browser (and in the backup, lib/recovery), as before. On for an account, new
 * notes and the Gloam address are derived from one root (the SDK's
 * walletNotes), so any device with the same wallet can rebuild the private
 * balance from the chain (rebuildFromChain), with nothing from this browser:
 *
 *   wallet   a signature of a fixed Sign-In with Ethereum message. Setting up
 *            signs twice and is refused for a wallet that signs differently each
 *            time, or whose signature is not its own key's (a smart or passkey
 *            wallet): those keep random notes and the backup.
 *   passkey  a passkey's PRF output. The way for a Gloam wallet: Turnkey makes
 *            its signatures and keeps them, so a root made from one could be
 *            rebuilt without the person (lib/embeddedRecovery).
 *
 * What is kept here, per account (lib/accountSlot), sealed with the notes
 * (lib/noteVault): the root, its check value, the next deposit index per vault
 * and the next receive index. The root never leaves the browser; neither does
 * anything derived from it, and a rebuild reads only public chain data.
 *
 * The check value is compared every time the root is used: a later setup or
 * sign-in that makes a different root (another wallet, a wallet that changed
 * how it signs) is refused before any note is made with it.
 *
 * Checked by scripts/selftest-wallet-notes.mts.
 */
import {
  WalletNotesError,
  WALLET_NOTES_PRF_SALT_TEXT,
  changeMemoIv,
  installWalletNotes,
  noteSecretFor,
  openWalletNotes,
  passkeyWalletNotes,
  readWalletScanEvents,
  scanWalletNotes,
  setUpWalletNotes,
  walletNoteKeys,
  type FoundNote,
  type WalletNoteKeys,
  type WalletNotesSigner,
  type WalletScanResult,
} from "@gloamtrade/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { boundAccount, onAccountBound, scopedKey, writableKey } from "./accountSlot";
import { walletNotesOn } from "./walletNotesFlag";
import type { LocalNote } from "./shield";

/** The account's wallet-notes state (sealed). */
export const WALLET_NOTES_KEY = "gloam.walletnotes.v1";
/** Fired on window when wallet notes turn on or off, or the state changes. */
export const WALLET_NOTES_EVENT = "gloam:wallet-notes";
/** Name of the passkey made for wallet notes. */
const PASSKEY_NAME = "Gloam private balance";

export type WalletNotesKind = "wallet" | "passkey";

type State = {
  v: 1;
  kind: WalletNotesKind;
  /** Lowercase address the root is for (the account bound when it was made). */
  account: string;
  accountIndex: number;
  check: Hex;
  /** 32 bytes, base64url. Spends every note it makes: sealed with the notes. */
  root: string;
  /** "<chainId>:<vault, lowercase>" to the next deposit index. */
  deposits: Record<string, number>;
  /** The next receive index a new Gloam address takes. */
  receiveNext: number;
  since: number;
};

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function validState(x: unknown): x is State {
  const s = x as State | null;
  return Boolean(
    s &&
      s.v === 1 &&
      (s.kind === "wallet" || s.kind === "passkey") &&
      typeof s.account === "string" &&
      typeof s.check === "string" &&
      typeof s.root === "string" &&
      s.deposits &&
      typeof s.deposits === "object" &&
      Number.isSafeInteger(s.receiveNext),
  );
}

/* ------------------------------------------------------------ storage */

let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => undefined);
  return run;
}

function vault() {
  return import("./noteVault");
}

async function readState(): Promise<State | null> {
  if (typeof window === "undefined") return null;
  const key = scopedKey(WALLET_NOTES_KEY);
  if (!key) return null;
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  const v = await vault();
  if (!v.isSealedValue(raw)) return null;
  await v.vaultKeyReady();
  const s = await v.openJson<unknown>(raw);
  return validState(s) ? s : null;
}

async function writeState(s: State | null): Promise<void> {
  const key = writableKey(WALLET_NOTES_KEY);
  if (s) localStorage.setItem(key, await (await vault()).sealJson(s));
  else localStorage.removeItem(key);
  keysCache = null;
  window.dispatchEvent(new Event(WALLET_NOTES_EVENT));
}

/* ------------------------------------------------------------ keys */

let keysCache: { at: string; keys: Promise<WalletNoteKeys> } | null = null;

/** The keys of the bound account's root, checked against its stored check. Null while wallet notes are off for it. */
async function keysOf(s: State | null): Promise<WalletNoteKeys | null> {
  if (!s) return null;
  const me = boundAccount();
  if (!me || me !== s.account) {
    // never make one account's notes with another's keys
    throw new WalletNotesError("Wallet notes here are for another account. Sign in with it, or turn wallet notes off.", "mismatch");
  }
  const at = `${s.account}:${s.check}`;
  if (!keysCache || keysCache.at !== at) {
    keysCache = { at, keys: walletNoteKeys(unb64url(s.root), { kind: s.kind, account: s.account, accountIndex: s.accountIndex }) };
  }
  const keys = await keysCache.keys;
  if (keys.check.toLowerCase() !== s.check.toLowerCase()) {
    keysCache = null;
    throw new WalletNotesError("The stored wallet-notes key doesn't match its check, so nothing new was made with it.", "mismatch");
  }
  return keys;
}

/** The bound account's wallet-notes keys, or null when wallet notes are off (or off for it). */
export async function walletNoteKeysNow(): Promise<WalletNoteKeys | null> {
  if (!walletNotesOn()) return null;
  return keysOf(await serial(readState));
}

export type WalletNotesStatus = { on: false } | { on: true; kind: WalletNotesKind; since: number; check: Hex };

/** Whether wallet notes are on for the bound account. */
export async function walletNotesStatus(): Promise<WalletNotesStatus> {
  if (!walletNotesOn()) return { on: false };
  const s = await serial(readState);
  return s && s.account === boundAccount() ? { on: true, kind: s.kind, since: s.since, check: s.check } : { on: false };
}

/* ------------------------------------------------------------ the source */

const netKey = (chainId: number, pool: string) => `${chainId}:${pool.toLowerCase()}`;

/** Hand out the next deposit index for a vault, saved before it is used, never handed out twice on this device. */
function takeDepositIndex(chainId: number, pool: Address): Promise<number> {
  return serial(async () => {
    const s = await readState();
    if (!s) throw new WalletNotesError("Wallet notes are off.", "bad_input");
    const k = netKey(chainId, pool);
    const index = s.deposits[k] ?? 0;
    await writeState({ ...s, deposits: { ...s.deposits, [k]: index + 1 } });
    return index;
  });
}

/** The vault of the local note whose nullifier is `spent`. */
async function networkOf(spent: bigint): Promise<{ chainId: number; pool: Address } | null> {
  const { getAllNotes } = await vault();
  for (const n of getAllNotes()) {
    if (!n.nullifier || !n.pool) continue;
    try {
      if (BigInt(n.nullifier) === spent) return { chainId: n.chainId, pool: n.pool };
    } catch {
      /* not a field element */
    }
  }
  return null;
}

let detach: (() => void) | null = null;

function detachNow() {
  detach?.();
  detach = null;
  keysCache = null;
}

/** Make new notes (and Gloam addresses) from the bound account's root when it has one, else at random. Runs on every bind. */
async function attach(): Promise<void> {
  detachNow();
  if (!walletNotesOn()) return;
  const account = boundAccount();
  const s = await serial(readState).catch(() => null);
  // the account may have changed while the state was read (a vault waiting for its passkey, say)
  if (!s || s.account !== account || boundAccount() !== account) return;
  detachNow();
  const { setReceiveIdentityMaker } = await import("./receiveTag");
  const uninstall = installWalletNotes({
    keys: walletNoteKeysNow,
    networkOf,
    nextDepositIndex: takeDepositIndex,
  });
  setReceiveIdentityMaker(makeReceiveIdentity);
  detach = () => {
    uninstall();
    setReceiveIdentityMaker(null);
  };
}

let started = false;
/**
 * Follow the bound account: lib/accountScope calls it after a bind while the
 * flag is on. Each later bind drops the last account's source at once and
 * attaches the new one's without holding up the bind.
 */
export async function startWalletNotes(): Promise<void> {
  if (!walletNotesOn() || started) return;
  started = true;
  onAccountBound(() => {
    detachNow();
    void attach().catch(() => undefined);
  });
  await attach();
}

/** The next Gloam address's key, from the root. */
async function makeReceiveIdentity(why: "new" | "rotate") {
  return serial(async () => {
    const s = await readState();
    const keys = await keysOf(s);
    if (!s || !keys) return null;
    const index = why === "new" ? Math.max(0, s.receiveNext - 1) : Math.max(1, s.receiveNext);
    await writeState({ ...s, receiveNext: Math.max(s.receiveNext, index + 1) });
    const { storedIdentityOf } = await import("./receiveTag");
    return storedIdentityOf(await keys.receiveKey(index));
  });
}

/**
 * The secret for a new deposit into `net`'s vault, or undefined to draw one at
 * random (wallet notes off). ShieldView and bridge deposits pass it to
 * makeBoundNotePoseidon.
 */
export async function walletDepositSecret(net: { chainId: number; pool: Address | null }): Promise<bigint | undefined> {
  if (!walletNotesOn() || !net.pool || !detach) return undefined;
  return noteSecretFor({ kind: "deposit", chainId: net.chainId, pool: net.pool });
}

/**
 * The IV for a payment's ticket that carries its change amount to the payer's
 * own wallet (changeMemoIv), or undefined (a random IV) when wallet notes are
 * off or this change was not made from the root.
 */
export async function walletChangeIv(
  w: { publicInputs: { nullifier: bigint }; changeNote: { secret: Hex; commitment: Hex; amountWei: string } },
  net: { chainId: number; pool: Address | null },
): Promise<Uint8Array | undefined> {
  if (!walletNotesOn() || !net.pool) return undefined;
  const keys = await walletNoteKeysNow().catch(() => null);
  if (!keys) return undefined;
  const derived = await keys.outputSecret(net.chainId, net.pool, w.publicInputs.nullifier, 1);
  if (derived !== BigInt(w.changeNote.secret)) return undefined;
  return (await changeMemoIv(keys, { chainId: net.chainId, pool: net.pool, changeCommitment: w.changeNote.commitment, changeAmount: BigInt(w.changeNote.amountWei) })) ?? undefined;
}

/* ------------------------------------------------------------ turning on and off */

async function save(keys: WalletNoteKeys, root: Uint8Array, kind: WalletNotesKind, old: State | null): Promise<void> {
  await serial(() =>
    writeState({
      v: 1,
      kind,
      account: keys.account,
      accountIndex: keys.accountIndex,
      check: keys.check,
      root: b64url(root),
      // a root made again (the same check) keeps its indices; a new root starts over
      deposits: old && old.check === keys.check ? old.deposits : {},
      receiveNext: old && old.check === keys.check ? old.receiveNext : 0,
      since: old && old.check === keys.check ? old.since : Date.now(),
    }),
  );
  await attach();
  await adoptReceiveKey(keys);
}

/** Make the root's Gloam address this account's current one. The address it had keeps opening here (and stays in the backup). */
async function adoptReceiveKey(keys: WalletNoteKeys): Promise<void> {
  const { importReceiveKeys, storedIdentityOf } = await import("./receiveTag");
  const s = await serial(readState);
  if (!s) return;
  const index = Math.max(0, s.receiveNext - 1);
  await importReceiveKeys({ current: storedIdentityOf(await keys.receiveKey(index)) });
  if (s.receiveNext < 1) await serial(async () => writeState({ ...(await readState())!, receiveNext: 1 }));
}

function signedInAs(address: string) {
  const me = boundAccount();
  if (!me || me !== address.toLowerCase()) {
    throw new WalletNotesError("Sign in with this wallet first.", "bad_input");
  }
}

/**
 * Turn wallet notes on with the connected wallet: two signatures of the same
 * message. Refused for a wallet that signs differently each time, or whose
 * signature is not its own key's; with an earlier setup on this device, refused
 * unless the root is the same.
 */
export async function turnOnWithWallet(signer: WalletNotesSigner): Promise<void> {
  if (!walletNotesOn()) throw new WalletNotesError("Wallet notes are not available.", "unsupported");
  signedInAs(signer.address);
  const old = await serial(readState);
  const { keys, root } = await setUpWalletNotes(signer, { check: old?.kind === "wallet" ? old.check : null });
  await save(keys, root, "wallet", old);
}

/** Turn wallet notes on with a passkey: "create" makes one, "use" asks for one made before (any synced device). */
export async function turnOnWithPasskey(mode: "create" | "use"): Promise<void> {
  if (!walletNotesOn()) throw new WalletNotesError("Wallet notes are not available.", "unsupported");
  const me = boundAccount();
  if (!me) throw new WalletNotesError("Sign in first.", "bad_input");
  const { passkeySecret } = await import("./recovery");
  const prf = await passkeySecret(mode, { saltText: WALLET_NOTES_PRF_SALT_TEXT, name: PASSKEY_NAME });
  const old = await serial(readState);
  const { keys, root } = await passkeyWalletNotes({ account: me, prf, check: old?.kind === "passkey" ? old.check : null });
  await save(keys, root, "passkey", old);
}

/** Sign once more with the wallet after the state was lost here, checked against `check` (from the backup or another device). */
export async function reopenWithWallet(signer: WalletNotesSigner, check: Hex): Promise<void> {
  signedInAs(signer.address);
  const { keys, root } = await openWalletNotes(signer, { check });
  await save(keys, root, "wallet", await serial(readState));
}

/**
 * Turn wallet notes off for this account. Notes already made stay in this
 * browser and keep working (their secrets are stored like any note's); new ones
 * are random again. Turning on again with the same wallet or passkey gives the
 * same keys.
 */
export async function turnOffWalletNotes(): Promise<void> {
  await serial(() => writeState(null));
  await attach();
}

/* ------------------------------------------------------------ rebuilding */

export type RebuildResult = {
  /** Notes found that this browser didn't have. */
  added: number;
  /** Unspent notes found, held already or not. */
  found: number;
  /** Change the chain shows but doesn't say the amount of (a claim-link payment's): the backup has it. */
  unread: number;
  /** Payments to the root's Gloam addresses. */
  received: number;
};

/** A found note as this browser keeps it. */
export function localNoteOf(n: FoundNote, net: { chainId: number; pool: Address }, account: string, now = Date.now()): LocalNote {
  return {
    id: `wn-${now}-${n.commitment.slice(2, 12)}`,
    chainId: net.chainId,
    pool: net.pool,
    asset: n.asset,
    amountWei: n.amount.toString(),
    commitment: n.commitment,
    secret: n.secret,
    nullifier: n.nullifier,
    bound: true,
    scheme: "poseidon",
    ...(n.leafIndex !== null ? { leafIndex: n.leafIndex } : {}),
    ...(n.tx ? { txHash: n.tx } : {}),
    from: account as Address,
    createdAt: now,
    status: "open",
    source: "local",
    ...(n.receive?.note ? { note: n.receive.note } : {}),
  };
}

/**
 * Rebuild this account's balance in `net`'s vault from the chain with the
 * root alone: every unspent note found that this browser doesn't hold is added,
 * the deposit and receive indices move past what the chain shows (so a second
 * device never takes an index this one used), and the root's Gloam addresses
 * the chain shows payments to are kept so those payments open. `deep` tries
 * every deposit in the vault, not just the wallet's and the routers' (slower;
 * finds a deposit Relay made when money was brought over from another chain).
 */
export async function rebuildFromChain(
  client: PublicClient,
  net: { chainId: number; pool: Address | null; deployBlock: bigint | null; payMemo: { address: Address; deployBlock: bigint; emitsPoster: boolean } | null; moveRouter?: Address | null },
  opts: { deep?: boolean } = {},
): Promise<RebuildResult> {
  const keys = await walletNoteKeysNow();
  if (!keys) throw new WalletNotesError("Turn wallet notes on first.", "bad_input");
  if (!net.pool) throw new WalletNotesError("This network has no vault yet.", "bad_input");
  const pool = net.pool;
  const { getAllNotes } = await vault();
  const { saveLocalNote } = await import("./shield");
  // the SDK may carry its own viem: the client is the same object either way
  const sdkClient = client as unknown as Parameters<typeof readWalletScanEvents>[0];
  const events = await readWalletScanEvents(sdkClient, { pool, fromBlock: net.deployBlock ?? 0n, board: net.payMemo });
  const mine = getAllNotes().filter((n) => n.chainId === net.chainId && n.pool?.toLowerCase() === pool.toLowerCase());
  const known = mine
    .filter((n) => n.secret && n.secret !== "0x" && n.scheme !== "keccak")
    .map((n) => ({ secret: n.secret, amount: BigInt(n.amountWei), asset: n.asset }));
  // Deposits come from the wallet, and from the routers that deposit for it: a vault
  // move's new note, and a private swap's refund and output notes (lib/vaultSwapRun).
  const { swapRoutersOn } = await import("./vaultSwap");
  const routers = swapRoutersOn(net.chainId).map((r) => r.address);
  const scan: WalletScanResult = await scanWalletNotes({
    keys,
    chainId: net.chainId,
    pool,
    events,
    depositors: opts.deep ? "any" : [keys.account, ...(net.moveRouter ? [net.moveRouter] : []), ...routers],
    routers,
    known,
    orphans: true,
    amountSearch: 2000,
  });
  const held = new Set(mine.map((n) => n.commitment.toLowerCase()));
  let added = 0;
  for (const n of scan.unspent) {
    if (held.has(n.commitment.toLowerCase())) continue;
    await saveLocalNote(localNoteOf(n, { chainId: net.chainId, pool }, keys.account));
    added++;
  }
  const receiveNext = await serial(async () => {
    const s = await readState();
    if (!s) return 0;
    const k = netKey(net.chainId, pool);
    const next = Math.max(s.receiveNext, scan.nextReceiveIndex, 1);
    await writeState({ ...s, deposits: { ...s.deposits, [k]: Math.max(s.deposits[k] ?? 0, scan.nextDepositIndex) }, receiveNext: next });
    return next;
  });
  // The root's Gloam addresses up to the newest one given out (here or on another
  // device): the newest is the current address, the rest keep opening payments.
  if (scan.nextReceiveIndex > 0 && receiveNext > 0) {
    const { importReceiveKeys, storedIdentityOf } = await import("./receiveTag");
    const previous = [];
    for (let i = 0; i < receiveNext - 1; i++) previous.push(storedIdentityOf(await keys.receiveKey(i)));
    await importReceiveKeys({ current: storedIdentityOf(await keys.receiveKey(receiveNext - 1)), previous });
  }
  return {
    added,
    found: scan.unspent.length,
    // a change this browser holds is not unread (a note spent before wallet notes has a random one)
    unread: scan.unread.filter((u) => !held.has(u.commitment.toLowerCase())).length,
    received: scan.notes.filter((n) => n.origin === "received").length,
  };
}
