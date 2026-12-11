/**
 * Self-test: wallet notes in the app (lib/walletNotes, NEXT_PUBLIC_WALLET_NOTES).
 *
 * Runs the app's own storage, account and note code with an in-memory browser.
 * Covers:
 *  - the flag off changes nothing: no source, random secrets and Gloam address,
 *    nothing stored, and state left from an earlier "on" is ignored
 *  - a wallet that signs differently each time, or whose signature is not its
 *    own key's, is refused, and nothing is stored
 *  - turned on: the root is sealed at rest, the Gloam address becomes the
 *    derived one (the old one still opens), deposits take indices in order,
 *    a send's change comes from the spent note, and its ticket carries the
 *    change in the IV
 *  - a stored root that doesn't match its check, or a later setup that makes a
 *    different root, makes no note
 *  - a fresh browser rebuilds the balance from a simulated chain with the
 *    wallet alone, random and derived notes side by side, and spends a found note
 *
 * The derivation vectors, the gap limit and the scan's corner cases are in the
 * SDK's test/walletNotes.selftest.mjs.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-wallet-notes.mts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { localStorage, resetBrowser } from "./browser-shim.mjs";
import { encodeAbiParameters, encodeEventTopics, hashMessage, parseAbi, serializeSignature, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.NEXT_PUBLIC_WALLET_NOTES;
delete process.env.NEXT_PUBLIC_PQ_ADDRESSES;
process.env.NEXT_PUBLIC_BNB_ENABLED = "1";
process.env.NEXT_PUBLIC_BNB_POOL = "0x89d3042390204f57b8b4F8949D3c2203E4002164";
process.env.NEXT_PUBLIC_BNB_DEPLOY_BLOCK = "134300000";
process.env.NEXT_PUBLIC_BNB_LIVE_SINCE = "19 November 2026";

const win = globalThis.window as unknown as Record<string, unknown>;
win.setTimeout = setTimeout;
win.clearTimeout = clearTimeout;
globalThis.fetch = (async (url: string | URL) => {
  throw new Error(`selftest-wallet-notes: no network calls allowed (${String(url)})`);
}) as typeof fetch;

// The SDK as the app's own modules load it (one instance: the note secret source is module state).
const sdk = createRequire(import.meta.url)("@gloamtrade/sdk") as typeof import("@gloamtrade/sdk");
const slot = await import("../src/lib/accountSlot");
const scope = await import("../src/lib/accountScope");
const vault = await import("../src/lib/noteVault");
const shield = await import("../src/lib/shield");
const nets = await import("../src/lib/networks");
const receive = await import("../src/lib/receiveTag");
const wn = await import("../src/lib/walletNotes");
scope.setPageReload(() => undefined);

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
async function rejectsWith(p: Promise<unknown>, code: string, msg: string) {
  await assert.rejects(p, (e: unknown) => (e as { code?: string }).code === code, msg);
}

const BNB = nets.getNetwork("bnb-mainnet");
assert.ok(BNB.pool && BNB.payMemo, "BNB Chain is on for this test, with its memo board");
const POOL = BNB.pool as Address;
const USDC = "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d" as Address;
// Published test keys: never funded.
const ME = privateKeyToAccount("0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318");
const STRANGER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const signer = (a = ME) => ({ address: a.address, sign: (message: string) => a.signMessage({ message }) });

async function newPage() {
  await vault.notesSettled();
  await slot.unbindSlot();
  await scope.signInAs(null);
}
async function signIn(address: Address) {
  await scope.signInAs(address);
  await vault.unlockNoteVault();
  // lib/accountScope starts wallet notes after the bind without waiting: let it finish
  await new Promise((r) => setTimeout(r, 20));
}
const flag = (on: boolean) => {
  if (on) process.env.NEXT_PUBLIC_WALLET_NOTES = "1";
  else delete process.env.NEXT_PUBLIC_WALLET_NOTES;
};
const walletNotesKeys = () => {
  const out: string[] = [];
  for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)!.startsWith("gloam.walletnotes")) out.push(localStorage.key(i)!);
  return out;
};

/* ------------------------------------------------------------ a small chain */

const POOL_ABI = parseAbi([
  "event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)",
  "event Transferred(bytes32 indexed nullifier, bytes32[2] newCommitments)",
  "event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)",
]);
type RawLog = { address: Address; topics: Hex[]; data: Hex; blockNumber: bigint; transactionHash: Hex; logIndex: number; removed: false };
const chain = {
  pool: [] as RawLog[],
  memos: [] as { args: { paymentCommitment: Hex; memo: Hex }; blockNumber: bigint; transactionHash: Hex }[],
  tree: new sdk.IncrementalMerkleTreePoseidon(),
  leaves: [] as Hex[],
  block: 134_500_000n,
};
const txHash = () => toHex(++chain.block, { size: 32 });
const raw = (topics: Hex[], data: Hex, tx: Hex): RawLog => ({ address: POOL, topics, data, blockNumber: chain.block, transactionHash: tx, logIndex: 0, removed: false });
async function insert(c: Hex) {
  chain.leaves.push(c.toLowerCase() as Hex);
  await chain.tree.insert(BigInt(c));
}
async function shieldOnChain(from: Address, secret: bigint, amount: bigint, asset = USDC) {
  const commitment = sdk.fieldToHex(await sdk.noteCommitmentPoseidon(secret, amount, asset)) as Hex;
  const tx = txHash();
  const topics = encodeEventTopics({ abi: POOL_ABI, eventName: "Shielded", args: { commitment, asset, from } }) as Hex[];
  chain.pool.push(raw(topics, encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [amount, BigInt(chain.leaves.length)]), tx));
  await insert(commitment);
  return { secret, amount, asset, commitment, tx };
}
async function transferOnChain(w: Awaited<ReturnType<typeof sdk.buildTransferWitness>>, memo?: string) {
  const tx = txHash();
  const nullifier = sdk.fieldToHex(w.publicInputs.nullifier) as Hex;
  const cs = [w.paymentNote.commitment, w.changeNote.commitment] as [Hex, Hex];
  const topics = encodeEventTopics({ abi: POOL_ABI, eventName: "Transferred", args: { nullifier } }) as Hex[];
  chain.pool.push(raw(topics, encodeAbiParameters([{ type: "bytes32[2]" }], [cs]), tx));
  await insert(cs[0]);
  await insert(cs[1]);
  if (memo) chain.memos.push({ args: { paymentCommitment: cs[0], memo: toHex(new TextEncoder().encode(memo)) }, blockNumber: chain.block, transactionHash: tx });
  return tx;
}
function unshieldOnChain(nullifier: Hex, to: Address, amount: bigint, asset = USDC) {
  const topics = encodeEventTopics({ abi: POOL_ABI, eventName: "Unshielded", args: { nullifier, asset, to } }) as Hex[];
  chain.pool.push(raw(topics, encodeAbiParameters([{ type: "uint256" }], [amount]), txHash()));
}
const pathOf = async (commitment: string) => chain.tree.path(chain.leaves.indexOf(commitment.toLowerCase() as Hex));
/** A read-only client over the chain above: the calls readWalletScanEvents makes. */
const client = {
  chain: { id: 56 },
  async getBlockNumber() {
    return chain.block;
  },
  async getLogs(args: { address: Address; event?: unknown; fromBlock: bigint; toBlock: bigint }) {
    const inRange = (b: bigint) => b >= args.fromBlock && b <= args.toBlock;
    if (args.event) return chain.memos.filter((m) => inRange(m.blockNumber));
    return chain.pool.filter((l) => inRange(l.blockNumber));
  },
} as unknown as Parameters<typeof wn.rebuildFromChain>[0];

/* ------------------------------------------------------------ the flag off */

await test("flag off: no source, random notes and address, nothing stored", async () => {
  flag(false);
  await signIn(ME.address);
  assert.equal(sdk.noteSecretSource(), null);
  assert.deepEqual(await wn.walletNotesStatus(), { on: false });
  assert.equal(await wn.walletDepositSecret(BNB), undefined);
  await rejectsWith(wn.turnOnWithWallet(signer()), "unsupported", "can't turn on");
  const keys = (await sdk.setUpWalletNotes(signer())).keys;
  const tag = (await receive.getOrCreateReceiveIdentity()).tag;
  assert.notEqual(tag, (await keys.receiveKey(0)).classicTag, "the address is random");
  const s = await sdk.randomSecretField();
  const c = await sdk.noteCommitmentPoseidon(s, 100n, USDC);
  const tree = new sdk.IncrementalMerkleTreePoseidon();
  await tree.insert(c);
  const path = await tree.path(0);
  const a = await sdk.buildTransferWitness({ secretHex: sdk.fieldToHex(s) as Hex, amountIn: 100n, amountPay: 40n, asset: USDC, path, toSelf: true, chainId: 56, pool: POOL });
  const b = await sdk.buildTransferWitness({ secretHex: sdk.fieldToHex(s) as Hex, amountIn: 100n, amountPay: 40n, asset: USDC, path, toSelf: true, chainId: 56, pool: POOL });
  assert.notEqual(a.changeNote.secret, b.changeNote.secret, "change is random");
  assert.notEqual(a.paymentNote.secret, b.paymentNote.secret, "a payment to self is random");
  assert.equal(await wn.walletChangeIv(a, BNB), undefined, "no IV");
  assert.deepEqual(walletNotesKeys(), [], "nothing stored");
});

/* ------------------------------------------------------------ signers that can't be a backup */

const nobleUrl = pathToFileURL(createRequire(createRequire(import.meta.url).resolve("viem")).resolve("@noble/curves/secp256k1")).href;
const { secp256k1 } = (await import(nobleUrl)) as { secp256k1: { sign: (h: string, k: string, o: object) => { r: bigint; s: bigint; recovery: number } } };
const randomSigner = {
  address: ME.address,
  async sign(m: string) {
    const s = secp256k1.sign(hashMessage(m).slice(2), "4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318", { lowS: true, extraEntropy: true });
    return serializeSignature({ r: toHex(s.r, { size: 32 }), s: toHex(s.s, { size: 32 }), yParity: s.recovery });
  },
};

await test("flag on: a wallet that signs differently each time is refused, nothing stored", async () => {
  flag(true);
  await newPage();
  await signIn(ME.address);
  await rejectsWith(wn.turnOnWithWallet(randomSigner), "not_steady", "random nonces");
  await rejectsWith(wn.turnOnWithWallet({ address: ME.address, sign: (m) => STRANGER.signMessage({ message: m }) }), "not_plain", "a smart account's owner key");
  await rejectsWith(wn.turnOnWithWallet(signer(STRANGER)), "bad_input", "another wallet than the one signed in");
  assert.deepEqual(await wn.walletNotesStatus(), { on: false });
  assert.deepEqual(walletNotesKeys(), []);
  assert.equal(sdk.noteSecretSource(), null);
});

/* ------------------------------------------------------------ on */

const keys = (await sdk.setUpWalletNotes(signer())).keys;
let randomTag = "";
let oldTicket = "";

await test("turned on: the root is sealed, the Gloam address is the wallet's, the old one still opens", async () => {
  randomTag = (await receive.getOrCreateReceiveIdentity()).tag;
  oldTicket = await receive.encryptTicketForTag("gloam1.to-old-address", randomTag);
  await wn.turnOnWithWallet(signer());
  const st = await wn.walletNotesStatus();
  assert.ok(st.on && st.kind === "wallet" && st.check === keys.check);
  const stored = localStorage.getItem(walletNotesKeys()[0]!)!;
  assert.ok(vault.isSealedValue(stored), "sealed");
  assert.ok(!stored.includes(keys.check.slice(2)) && !/root|deposits/.test(stored), "nothing readable at rest");
  assert.equal((await receive.getOrCreateReceiveIdentity()).tag, (await keys.receiveKey(0)).classicTag, "the derived address");
  assert.equal(await receive.decryptTicketWithLocalTag(oldTicket), "gloam1.to-old-address", "the old address still opens");
  assert.notEqual(sdk.noteSecretSource(), null, "the source is installed");
});

await test("deposits take indices in order, saved; a new address takes the next index", async () => {
  assert.equal(await wn.walletDepositSecret(BNB), await keys.depositSecret(56, POOL, 0));
  assert.equal(await wn.walletDepositSecret(BNB), await keys.depositSecret(56, POOL, 1));
  assert.equal(await wn.walletDepositSecret({ chainId: 56, pool: null }), undefined, "no vault, no secret");
  const rotated = await receive.rotateReceiveIdentity();
  assert.equal(rotated.tag, (await keys.receiveKey(1)).classicTag);
  // the page reloads: the indices carry on
  await newPage();
  await signIn(ME.address);
  assert.equal(await wn.walletDepositSecret(BNB), await keys.depositSecret(56, POOL, 2));
  assert.equal((await receive.getOrCreateReceiveIdentity()).tag, (await keys.receiveKey(1)).classicTag, "sticky");
});

/* ------------------------------------------------------------ the chain, made on this browser */

const payee = await sdk.generateReceiveKey({ postQuantum: false });
const made: Record<string, { commitment: Hex; amount: bigint }> = {};
await test("this browser makes notes the way the app does", async () => {
  // reset the chain: indices 0-2 above were handed out and never used
  const d3 = await shieldOnChain(ME.address, (await wn.walletDepositSecret(BNB))!, 100_000000n); // index 3
  const n3 = { ...d3 };
  await shieldOnChain(STRANGER.address, await sdk.randomSecretField(), 55_000000n);
  const local = (s: { secret: bigint; amount: bigint; commitment: Hex }, id: string) =>
    shield.saveLocalNote({
      id,
      chainId: 56,
      pool: POOL,
      asset: USDC,
      amountWei: s.amount.toString(),
      commitment: s.commitment,
      secret: sdk.fieldToHex(s.secret) as Hex,
      bound: true,
      scheme: "poseidon",
      createdAt: Date.now(),
      status: "open",
      source: "local",
    });
  await local(n3, "dep-3");
  // a payment of 30 to someone's Gloam address: no chain or vault passed, the source finds them from the note
  const nul3 = await sdk.noteNullifierPoseidon(n3.secret, BigInt(n3.commitment));
  await shield.saveLocalNote({ ...shield.loadLocalNotes(null, BNB).find((n) => n.id === "dep-3")!, nullifier: sdk.fieldToHex(nul3) as Hex });
  const pay = await sdk.buildTransferWitness({ secretHex: sdk.fieldToHex(n3.secret) as Hex, amountIn: n3.amount, amountPay: 30_000000n, asset: USDC, path: await pathOf(n3.commitment) });
  assert.equal(BigInt(pay.changeNote.secret), await keys.outputSecret(56, POOL, nul3, 1), "the change is made from the spent note");
  const iv = await wn.walletChangeIv(pay, BNB);
  assert.ok(iv, "the change goes in the ticket's IV");
  const plain = sdk.encodeNotePackage({ pool: POOL, asset: USDC, amountWei: pay.paymentNote.amountWei, secret: pay.paymentNote.secret, commitment: pay.paymentNote.commitment, chainId: 56 });
  const sealed = await receive.encryptTicketForTag(plain, payee.tag, { iv });
  assert.equal(await sdk.openSealedTicket(sealed, payee), plain, "the payee opens it as any payment");
  await transferOnChain(pay, sealed);
  // a partial cash out of 25 from the 70: the split stays with the sender (lib/cashOutSplit), then 25 leaves
  const c70 = { secret: BigInt(pay.changeNote.secret), amount: 70_000000n, commitment: pay.changeNote.commitment as Hex };
  const split = await sdk.buildTransferWitness({ secretHex: sdk.fieldToHex(c70.secret) as Hex, amountIn: c70.amount, amountPay: 25_000000n, asset: USDC, path: await pathOf(c70.commitment), toSelf: true, chainId: 56, pool: POOL });
  await transferOnChain(split);
  unshieldOnChain(split.paymentNote.nullifier as Hex, ME.address, 25_000000n);
  made.rest = { commitment: split.changeNote.commitment as Hex, amount: 45_000000n };
  // a stranger pays 12 to the address this browser gave out (receive index 1)
  const sNote = await shieldOnChain(STRANGER.address, await sdk.randomSecretField(), 20_000000n);
  sdk.setNoteSecretSource(null); // the stranger's browser has no wallet notes
  const sPay = await sdk.buildTransferWitness({ secretHex: sdk.fieldToHex(sNote.secret) as Hex, amountIn: 20_000000n, amountPay: 12_000000n, asset: USDC, path: await pathOf(sNote.commitment) });
  const myTag = (await receive.getOrCreateReceiveIdentity()).tag;
  const toMe = await sdk.sealToReceiveTag(
    sdk.encodeNotePackage({ pool: POOL, asset: USDC, amountWei: "12000000", secret: sPay.paymentNote.secret, commitment: sPay.paymentNote.commitment, chainId: 56, note: "Invoice 9" }),
    myTag,
  );
  await transferOnChain(sPay, toMe);
  made.received = { commitment: sPay.paymentNote.commitment as Hex, amount: 12_000000n };
  // back on this browser: the source again (the page's bind installs it)
  await newPage();
  await signIn(ME.address);
  assert.notEqual(sdk.noteSecretSource(), null);
  // a random note from before wallet notes, spent now with a payment: its change is derived from its nullifier
  const old = await shieldOnChain(ME.address, await sdk.randomSecretField(), 10_000000n);
  const oldPay = await sdk.buildTransferWitness({ secretHex: sdk.fieldToHex(old.secret) as Hex, amountIn: 10_000000n, amountPay: 4_000000n, asset: USDC, path: await pathOf(old.commitment), chainId: 56, pool: POOL });
  const oldIv = await wn.walletChangeIv(oldPay, BNB);
  const oldSealed = await receive.encryptTicketForTag(
    sdk.encodeNotePackage({ pool: POOL, asset: USDC, amountWei: "4000000", secret: oldPay.paymentNote.secret, commitment: oldPay.paymentNote.commitment, chainId: 56 }),
    payee.tag,
    { iv: oldIv },
  );
  await transferOnChain(oldPay, oldSealed);
  made.oldChange = { commitment: oldPay.changeNote.commitment as Hex, amount: 6_000000n };
  // and one more deposit (index 4), kept
  const d4 = await shieldOnChain(ME.address, (await wn.walletDepositSecret(BNB))!, 9_000000n);
  made.d4 = { commitment: d4.commitment, amount: 9_000000n };
});

/* ------------------------------------------------------------ the guard */

await test("a root that doesn't match its check makes no note", async () => {
  const key = walletNotesKeys()[0]!;
  const good = localStorage.getItem(key)!;
  const state = (await vault.openJson<Record<string, unknown>>(good))!;
  localStorage.setItem(key, await vault.sealJson({ ...state, check: "0x00000000000000000000000000000000" }));
  await rejectsWith(wn.walletDepositSecret(BNB) as Promise<unknown>, "mismatch", "no deposit secret");
  const s = await sdk.randomSecretField();
  const tree = new sdk.IncrementalMerkleTreePoseidon();
  await tree.insert(await sdk.noteCommitmentPoseidon(s, 5n, USDC));
  await rejectsWith(
    sdk.buildTransferWitness({ secretHex: sdk.fieldToHex(s) as Hex, amountIn: 5n, amountPay: 1n, asset: USDC, path: await tree.path(0), chainId: 56, pool: POOL }),
    "mismatch",
    "no send: the change would come from the wrong root",
  );
  // a setup that makes another root than the stored one is refused too
  await rejectsWith(wn.turnOnWithWallet(signer()), "mismatch", "a different root than the stored check");
  localStorage.setItem(key, good);
  assert.equal((await wn.walletNoteKeysNow())?.check, keys.check, "the real state works again");
});

/* ------------------------------------------------------------ a fresh browser */

await test("a fresh browser rebuilds the balance from the chain with the wallet alone, and spends it", async () => {
  resetBrowser();
  await newPage();
  await signIn(ME.address);
  assert.deepEqual(shield.loadWalletNotes(ME.address, BNB), [], "nothing here");
  await wn.turnOnWithWallet(signer());
  const r = await wn.rebuildFromChain(client, BNB);
  const notes = shield.loadWalletNotes(ME.address, BNB);
  const amountOf = (c: Hex) => notes.find((n) => n.commitment.toLowerCase() === c.toLowerCase())?.amountWei;
  assert.equal(amountOf(made.rest.commitment), "45000000", "the cash out's rest");
  assert.equal(amountOf(made.received.commitment), "12000000", "the payment to the wallet's address");
  assert.equal(notes.find((n) => n.commitment.toLowerCase() === made.received.commitment.toLowerCase())?.note, "Invoice 9", "with the payer's note");
  assert.equal(amountOf(made.oldChange.commitment), "6000000", "a random note's derived change, from the board");
  assert.equal(amountOf(made.d4.commitment), "9000000", "the last deposit, past the unused indices");
  assert.equal(notes.length, 4, "nothing that isn't the account's");
  assert.equal(r.added, 4);
  assert.equal(r.received, 1);
  const total = notes.reduce((s, n) => s + BigInt(n.amountWei), 0n);
  assert.equal(total, 72_000000n, "100 - 30 - 25 + 12 + 6 + 9");
  // the next deposit doesn't reuse an index the chain shows
  assert.equal(await wn.walletDepositSecret(BNB), await keys.depositSecret(56, POOL, 5));
  // the Gloam address given out last is this browser's again
  assert.equal((await receive.getOrCreateReceiveIdentity()).tag, (await keys.receiveKey(1)).classicTag);
  // spend a found note: it is in this account's store, and its witness opens the leaf
  const n = notes.find((x) => x.commitment.toLowerCase() === made.rest.commitment.toLowerCase())!;
  assert.equal(vault.noteOwnerProblem(n), null, "the account's own note");
  const w = await sdk.buildTransferWitness({ secretHex: n.secret, amountIn: BigInt(n.amountWei), amountPay: 5_000000n, asset: n.asset, path: await pathOf(n.commitment) });
  assert.ok(w.checks.commitmentMatches && w.blocker === null, "a found note spends");
  // a second rebuild adds nothing
  assert.equal((await wn.rebuildFromChain(client, BNB)).added, 0);
});

await test("flag off again: state from before is ignored, notes stay", async () => {
  flag(false);
  await newPage();
  await signIn(ME.address);
  assert.equal(sdk.noteSecretSource(), null, "no source");
  assert.equal(await wn.walletDepositSecret(BNB), undefined);
  assert.deepEqual(await wn.walletNotesStatus(), { on: false });
  assert.equal(shield.loadWalletNotes(ME.address, BNB).length, 4, "the notes are still here and spendable");
  flag(true);
  await newPage();
  await signIn(ME.address);
  await wn.turnOffWalletNotes();
  assert.equal(sdk.noteSecretSource(), null, "turned off: no source");
  assert.deepEqual(walletNotesKeys(), []);
  assert.equal(shield.loadWalletNotes(ME.address, BNB).length, 4, "turning off loses nothing");
});

console.log(`selftest-wallet-notes: ${passed} passed`);
process.exit(0);
