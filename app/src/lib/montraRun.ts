"use client";

/**
 * Launching on Montra, or buying a Montra token, from the private balance on Elysium,
 * in the browser (lib/montra has the launcher and the escrow). The same steps as a
 * private name claim (lib/nameClaimRun):
 *
 *   1. carve a note of exactly what the launch or buy needs, through the relay, if no
 *      note is already that amount;
 *   2. make the refund note (its secret also gives the one-time exit key), work out
 *      the escrow (from the note, every field of the launch or buy, the refund note,
 *      the exit key and a deadline), check it and the action's hash against the
 *      launcher, and prove the unshield to it;
 *   3. save the refund note before anything is sent, out of the balance until the
 *      sync settles it (it lands only if someone sent the unshield on its own), with
 *      what sending it again needs (`montra`);
 *   4. hand the proofs to the Gloam relay. No wallet of the person's ever submits or
 *      pays: Montra sees the shared launcher as creator, and the fresh address gets
 *      the tokens and the rest of the note.
 */
import { decodeEventLog, type Address, type Hex } from "viem";
import { buildPoseidonUnshieldWitness } from "./proverPoseidon";
import { fieldToBytes32, proveShieldInBrowser, proveUnshieldInBrowser } from "./proveClient";
import { noteNullifierPoseidon } from "./notePoseidon";
import { fieldToHex, hexToField } from "./poseidon";
import { prepareBridgeNote } from "./bridgePrivate";
import { moveRevertedNotes } from "./claimSweep";
import { freshPath, networkOfNote, spendPlanFor, spendWaitMessage, splitNote } from "./cashOutSplit";
import type { PoseidonMerklePath } from "./merklePoseidon";
import { provingLine, stepStatus } from "./progressCopy";
import { RelaySubmitError, relayMontra, relayMontraExit, waitForTx } from "./relay/client";
import { publicClientFor } from "./rhClient";
import { assertNoteOnNetwork, saveLocalNote, shieldPoolAbi, updateLocalNote, type LocalNote } from "./shield";
import { ELYSIUM } from "./elysium";
import { getNetwork } from "./networks";
import { noteForPrice } from "./nameClaim";
import { pickClaimNote } from "./nameClaimRun";
import {
  MONTRA_CHAIN_ID,
  MONTRA_DEADLINE_SECONDS,
  MONTRA_FACTORY,
  MONTRA_LAUNCHER_ADDRESS,
  MONTRA_NATIVE,
  NO_PERMIT,
  buyToJson,
  launchToJson,
  montraBuyHash,
  montraContracts,
  montraEscrowAddress,
  montraEscrowKey,
  montraExitAccount,
  montraExitDigest,
  montraFactoryAbi,
  montraLaunchHash,
  montraLaunchProblem,
  montraLauncherAbi,
  montraRefundAmount,
  montraRefundEscrowKey,
  type MontraBuy,
  type MontraLaunchParams,
  type MontraRefundInfo,
} from "./montra";

const MAYBE_SENT = new Set(["maybe_sent", "rpc", "network", "error", "internal", "in_flight"]);

export const MONTRA_MAYBE_SENT = "It may have gone out and may still land. Your money is safe in the vault either way.";
export const MONTRA_REVERTED =
  "It didn't go through. Your money is safe in the vault and moves to a fresh private balance in about a minute. Then try again.";
/** Reverted with its note spent: the money waits at the escrow and the sync puts it back. */
export const MONTRA_REFUNDING = "It didn't go through. Your money is on its way back to your private balance, less 1% in fees.";

/** The Elysium vault, where the launcher spends notes. */
function elysium() {
  const network = getNetwork("elysium-mainnet");
  if (!ELYSIUM || !network.pool || network.chainId !== MONTRA_CHAIN_ID) throw new Error("The Elysium vault isn't set up here.");
  return network;
}

/** A fresh 32-byte salt: the token's address is fixed by the launcher and this, so each launch needs its own. */
function randomSalt(): Hex {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return `0x${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}` as Hex;
}

type Common = {
  /** The person's open notes in the Elysium vault, in the asset this spends. */
  notes: readonly LocalNote[];
  /** The vault's cash-out fee now. */
  feeBps: number;
  owner: Address;
  onStatus: (s: string) => void;
};

/** Steps 1 to 3, the same for a launch and a buy. Returns what the relay needs. */
async function prepare(args: Common & {
  asset: Address;
  /** What must arrive at the launcher, after the vault's fee. */
  need: bigint;
  actionHashOf: (exitKey: Address) => Hex;
  /** The launcher's own hash of the action, read on chain, to match ours. */
  readActionHash: () => Promise<Hex>;
  infoOf: (base: Omit<MontraRefundInfo, "launch" | "buy">) => MontraRefundInfo;
}) {
  const launcher = MONTRA_LAUNCHER_ADDRESS;
  if (!launcher) throw new Error("Private launches on Montra are not live yet.");
  const network = elysium();
  const client = publicClientFor(network);

  const amount = noteForPrice(args.need, args.feeBps);
  const note = pickClaimNote(args.notes, amount);
  if (!note) throw new Error("No single private balance covers this yet. Add more privately, then try again.");
  assertNoteOnNetwork(note, network);
  const moving = spendWaitMessage(note);
  if (moving) throw new Error(moving);

  // 1. A note of exactly what this needs (the rest stays a note of its own).
  let target = note;
  // the split's own read of the new note's path, once it landed: step 2 proves against it
  let splitPath: PoseidonMerklePath | null = null;
  const plan = spendPlanFor(note, amount);
  const steps = plan === "direct" ? 1 : 2;
  if (plan !== "direct") {
    const start = await freshPath(note.commitment, network);
    if (!start) throw new Error("Could not read your private balance. Refresh and try again.");
    const split = await splitNote({
      note,
      amount,
      path: start.path,
      owner: args.owner,
      relayOn: true,
      allowWhole: plan === "move",
      sendWithWallet: () => Promise.reject(new Error("Private launches go through the Gloam relay.")),
      onStatus: stepStatus(args.onStatus, 1, 2),
    });
    target = split.part;
    splitPath = split.partPath;
  }
  const targetWei = BigInt(target.amountWei);

  // 2. The refund note, the exit key it carries, the escrow, and the proof to it.
  stepStatus(args.onStatus, steps, steps)(provingLine("Proving privately", network.proofSystem));
  const back = await prepareBridgeNote(montraRefundAmount(targetWei), args.asset, network, args.owner);
  const exitKey = montraExitAccount(back.note.secret).address;
  const nullifier =
    target.nullifier && target.nullifier !== "0x"
      ? target.nullifier
      : (fieldToHex(await noteNullifierPoseidon(hexToField(target.secret), hexToField(target.commitment))) as Hex);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + MONTRA_DEADLINE_SECONDS);
  const actionHash = args.actionHashOf(exitKey);
  const refund = { proof: back.proof, commitment: back.note.commitment, amount: BigInt(back.note.amountWei) };
  const key = montraEscrowKey({ nullifier, amount: targetWei }, actionHash, refund, exitKey, deadline);
  const escrow = montraEscrowAddress(launcher, args.asset, key);
  const [launcherSays, hashSays] = await Promise.all([
    client.readContract({ address: launcher, abi: montraLauncherAbi, functionName: "escrowFor", args: [args.asset, key] }),
    args.readActionHash(),
  ]);
  if (launcherSays.toLowerCase() !== escrow.toLowerCase() || hashSays.toLowerCase() !== actionHash.toLowerCase()) {
    throw new Error("This didn't check out against the launcher, so nothing was sent. Refresh and try again.");
  }
  const at = splitPath ? { path: splitPath } : await freshPath(target.commitment, network);
  if (!at) throw new Error("Could not read your private balance. Refresh and try again.");
  const w = await buildPoseidonUnshieldWitness({ secretHex: target.secret, amount: targetWei, asset: target.asset, to: escrow, path: at.path });
  if (!w.checks.commitmentMatches) throw new Error(w.blocker ?? "This balance does not match the vault.");
  if (fieldToBytes32(w.publicInputs.nullifier).toLowerCase() !== nullifier.toLowerCase()) throw new Error("This balance does not match the vault.");
  const { proofBytes } = await proveUnshieldInBrowser(w.circomInput);

  // 3. The refund note on disk before anything is sent.
  const info = args.infoOf({ launcher, asset: args.asset, amount: targetWei.toString(), exitKey, deadline: deadline.toString() });
  const refundNote: LocalNote = {
    ...back.note,
    id: `mtr-${Date.now()}`,
    sweptFrom: { id: target.id, nullifier },
    sweepPending: true,
    montra: info,
  };
  await saveLocalNote(refundNote);
  return {
    launcher,
    network,
    client,
    target,
    refundNote,
    info,
    spend: { proof: proofBytes, root: fieldToBytes32(w.publicInputs.root), nullifier, asset: args.asset, amount: targetWei },
    refund,
    exitKey,
    deadline,
  };
}

/** Step 4 and after: send, wait, and settle the two notes. */
async function sendAndSettle(
  prep: Awaited<ReturnType<typeof prepare>>,
  send: () => Promise<Hex>,
  onStatus: (s: string) => void,
  landing: string
): Promise<{ hash: Hex; refunded: boolean }> {
  const { client, network, target, refundNote, info } = prep;
  let hash: Hex;
  try {
    hash = await send();
  } catch (e) {
    // With no hash, a sync moves the note once it has sat unspent for an hour (lib/claimSweep markRevertedSwap).
    if (e instanceof RelaySubmitError && MAYBE_SENT.has(e.code)) throw new Error(MONTRA_MAYBE_SENT);
    throw e;
  }
  const sent = { hash, at: Date.now() };
  await updateLocalNote(refundNote.id, { montra: { ...info, sent } }).catch(() => {});
  onStatus(landing);
  let outcome: "success" | "reverted";
  try {
    outcome = await waitForTx(hash, undefined, client);
  } catch {
    throw new Error(MONTRA_MAYBE_SENT);
  }
  if (outcome === "reverted") {
    const spent = await client
      .readContract({ address: network.pool!, abi: shieldPoolAbi, functionName: "isSpent", args: [prep.spend.nullifier] })
      .catch(() => null);
    if (spent === true) throw new Error(MONTRA_REFUNDING);
    // its unshield proof is public now and valid until the note moves: move it (lib/claimSweep)
    await updateLocalNote(target.id, { swapProofAt: sent.at }).catch(() => {});
    void moveRevertedNotes().catch(() => {});
    throw new Error(MONTRA_REVERTED);
  }
  const refunded = await client
    .readContract({ address: network.pool!, abi: shieldPoolAbi, functionName: "commitmentSeen", args: [refundNote.commitment] })
    .catch(() => null);
  updateLocalNote(target.id, { status: "recovered", movedBack: false, txHash: hash });
  if (refunded === null) throw new Error(MONTRA_MAYBE_SENT);
  if (refunded) {
    const p = await freshPath(refundNote.commitment, network);
    updateLocalNote(refundNote.id, { status: "open", sweepPending: false, txHash: hash, ...(p ? { leafIndex: p.leafIndex } : {}) });
  } else {
    updateLocalNote(refundNote.id, { status: "recovered", sweepPending: false });
  }
  return { hash, refunded };
}

/** What a private launch takes from the person: everything but the salt, the row's supply and the permit. */
export type PrivateLaunchInput = Omit<MontraLaunchParams, "salt" | "supply" | "permit" | "firstBuyMinOut">;

/**
 * Launches `launch` on Montra from a private HYPE balance. The first buy and `gas`
 * HYPE go to `to`, a fresh address. Returns the new token, or refunded when someone
 * sent the note's unshield on its own first (the money then came back as a note).
 */
export async function runPrivateLaunch(
  args: Common & { launch: PrivateLaunchInput; to: Address; gas: bigint }
): Promise<{ hash: Hex; token: Address | null; refunded: boolean }> {
  const launcher = MONTRA_LAUNCHER_ADDRESS;
  if (!launcher) throw new Error("Private launches on Montra are not live yet.");
  const network = elysium();
  const client = publicClientFor(network);
  const p: MontraLaunchParams = { ...args.launch, supply: 0n, salt: randomSalt(), firstBuyMinOut: 0n, permit: { ...NO_PERMIT } };
  const problem = montraLaunchProblem(p, args.to);
  if (problem) throw new Error(problem);

  // Montra as it stands: the factory the launcher pins, a HYPE row that is on, and its fee.
  const [{ factoryOk }, row, launchFee] = await Promise.all([
    montraContracts(client),
    client.readContract({ address: MONTRA_FACTORY, abi: montraFactoryAbi, functionName: "getConfig", args: [p.configId] }),
    client.readContract({ address: MONTRA_FACTORY, abi: montraFactoryAbi, functionName: "launchFee" }),
  ]);
  if (!factoryOk) throw new Error("Montra moved its launch contract. Private launches are paused until Gloam checks the new one.");
  if (!row.enabled || row.quote !== MONTRA_NATIVE) throw new Error("This fee tier isn't open for HYPE launches right now. Pick another.");

  const prep = await prepare({
    ...args,
    asset: MONTRA_NATIVE,
    need: launchFee + p.firstBuyAmount + args.gas,
    actionHashOf: () => montraLaunchHash(p, args.to),
    readActionHash: () => client.readContract({ address: launcher, abi: montraLauncherAbi, functionName: "launchHash", args: [p, args.to] }),
    infoOf: (base) => ({ ...base, launch: launchToJson(p, args.to) }),
  });
  args.onStatus(`Launching $${p.symbol} through the Gloam relay…`);
  const { hash, refunded } = await sendAndSettle(
    prep,
    () =>
      relayMontra({
        chainId: network.chainId,
        kind: "launch",
        launcher,
        spend: prep.spend,
        launch: launchToJson(p, args.to),
        refund: prep.refund,
        exitKey: prep.exitKey,
        deadline: prep.deadline,
      }),
    args.onStatus,
    `Launching $${p.symbol} on Montra…`
  );
  if (refunded) return { hash, token: null, refunded };
  return { hash, token: await launchedToken(client, hash).catch(() => null), refunded };
}

async function launchedToken(client: ReturnType<typeof publicClientFor>, hash: Hex): Promise<Address | null> {
  const receipt = await client.getTransactionReceipt({ hash });
  for (const log of receipt.logs) {
    if (!MONTRA_LAUNCHER_ADDRESS || log.address.toLowerCase() !== MONTRA_LAUNCHER_ADDRESS.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: montraLauncherAbi, data: log.data, topics: log.topics });
      if (ev.eventName === "PrivateLaunch") return ev.args.token;
    } catch {
      /* another event */
    }
  }
  return null;
}

/**
 * Buys a Montra token with one private note, in the pool's quote asset. The tokens,
 * and `keep` HYPE for gas out of a HYPE note, go to `buy.to`.
 */
export async function runPrivateBuy(
  args: Common & { buy: Omit<MontraBuy, "router">; asset: Address; spend: bigint }
): Promise<{ hash: Hex; refunded: boolean }> {
  const launcher = MONTRA_LAUNCHER_ADDRESS;
  if (!launcher) throw new Error("Private buys on Montra are not live yet.");
  const network = elysium();
  const client = publicClientFor(network);
  const { router } = await montraContracts(client);
  const b: MontraBuy = { ...args.buy, router };
  if (args.asset !== MONTRA_NATIVE && b.keep !== 0n) throw new Error("Only a HYPE balance can leave gas at the wallet.");

  const prep = await prepare({
    ...args,
    need: args.spend + b.keep,
    actionHashOf: () => montraBuyHash(b),
    readActionHash: () => client.readContract({ address: launcher, abi: montraLauncherAbi, functionName: "buyHash", args: [b] }),
    infoOf: (base) => ({ ...base, buy: buyToJson(b) }),
  });
  args.onStatus("Buying through the Gloam relay…");
  return sendAndSettle(
    prep,
    () =>
      relayMontra({
        chainId: network.chainId,
        kind: "buy",
        launcher,
        spend: prep.spend,
        buy: buyToJson(b),
        refund: prep.refund,
        exitKey: prep.exitKey,
        deadline: prep.deadline,
      }),
    args.onStatus,
    "Buying on Montra…"
  );
}

const UNUSED_PROOF = `0x${"00".repeat(64)}` as Hex;
const UNUSED_ROOT = `0x${"00".repeat(32)}` as Hex;
const RETRY_MS = 60_000;
const BLOCKED_RETRY_MS = 10 * 60_000;
const lastTry = new Map<string, number>();

/**
 * Puts a launch's or a buy's waiting money back as its refund note: a sync found the
 * spent note's money at the escrow (lib/claimSweep). The same call, sent again, takes
 * the launcher's refunding branch, which never reads the spend proof; the refund's
 * shield proof is made again from the note's secret. True when one was sent.
 */
export async function finishMontraRefund(note: LocalNote): Promise<boolean> {
  const info = note.montra;
  const from = note.sweptFrom;
  if (!info || !from || !note.sweepPending) return false;
  const last = lastTry.get(note.id);
  if (last !== undefined && Date.now() - last < (note.refundHeld === "blocked" ? BLOCKED_RETRY_MS : RETRY_MS)) return false;
  lastTry.set(note.id, Date.now());

  const { proofBytes } = await proveShieldInBrowser({
    commitment: BigInt(note.commitment).toString(),
    amount: note.amountWei,
    asset: BigInt(note.asset).toString(),
    secret: BigInt(note.secret).toString(),
  });
  const common = {
    chainId: note.chainId,
    launcher: info.launcher,
    spend: { proof: UNUSED_PROOF, root: UNUSED_ROOT, nullifier: from.nullifier, asset: info.asset, amount: BigInt(info.amount) },
    refund: { proof: proofBytes, commitment: note.commitment, amount: BigInt(note.amountWei) },
    exitKey: info.exitKey,
    deadline: BigInt(info.deadline),
  };
  const hash = info.launch
    ? await relayMontra({ ...common, kind: "launch", launch: info.launch })
    : info.buy
      ? await relayMontra({ ...common, kind: "buy", buy: info.buy })
      : null;
  if (!hash) return false;
  const net = networkOfNote(note);
  await waitForTx(hash, undefined, net ? publicClientFor(net) : undefined).catch(() => null);
  return true;
}

/**
 * Takes a launch's or a buy's waiting money out to `to`, in the clear, when its refund
 * can't land (GloamMontraLauncher.exit). The key that signs comes from the refund
 * note's secret and stays here; the signature names `to`.
 */
export async function exitMontra(note: LocalNote, to: Address): Promise<Hex> {
  const info = note.montra;
  const from = note.sweptFrom;
  if (!info || !from) throw new Error("This balance has no exit.");
  const key = montraRefundEscrowKey(info, from.nullifier, note.commitment, BigInt(note.amountWei));
  const account = montraExitAccount(note.secret);
  if (account.address.toLowerCase() !== info.exitKey.toLowerCase()) throw new Error("This note doesn't hold this exit's key.");
  const escrow = montraEscrowAddress(info.launcher, info.asset, key);
  const net = networkOfNote(note);
  const stops = [escrow, info.launcher, net?.pool ?? null, info.asset, MONTRA_FACTORY].filter(Boolean) as Address[];
  if (stops.some((a) => a.toLowerCase() === to.toLowerCase())) throw new Error("An exit can't go to that address. Pick a wallet address.");
  const signature = await account.sign({ hash: montraExitDigest(note.chainId, info.launcher, escrow, to) });
  const hash = await relayMontraExit({ chainId: note.chainId, launcher: info.launcher, asset: info.asset, key, to, signature });
  const outcome = await waitForTx(hash, undefined, net ? publicClientFor(net) : undefined);
  if (outcome !== "success") throw new Error("The exit didn't go through, and the money is still waiting. Try again in a minute.");
  await updateLocalNote(note.id, { status: "recovered", sweepPending: false, refundHeld: undefined, txHash: hash });
  return hash;
}

