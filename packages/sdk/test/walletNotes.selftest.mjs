/**
 * Wallet notes: every new note's secret, the receive key and its ML-KEM seed
 * derived from one root (a wallet signature or a passkey), and the scan that
 * rebuilds a balance from the chain with that root alone.
 *
 * Checks:
 *  - the derivation vectors below (fixed: a change to any of them changes every
 *    wallet-notes account's keys, so it needs a new version, never an edit)
 *  - a wallet that signs differently each time is refused (not_steady), a
 *    signature that is not the address's own is refused (not_plain), and the
 *    high-s twin of a signature makes the same root
 *  - a later sign-in that makes a different root is caught (mismatch)
 *  - derived values look random (range, bit balance)
 *  - a source makes the change and a self-payment from the spent note, and
 *    leaves a payment to someone else random; no source changes nothing
 *  - a fresh device rebuilds the balance from a simulated chain with the keys
 *    alone, and spends a found note (its witness opens the leaf)
 *  - the deposit gap limit, random and derived notes side by side
 *
 * Run after build:  node test/walletNotes.selftest.mjs
 */
import { createRequire } from "module";
import { pathToFileURL } from "url";
import { hashMessage, serializeSignature } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  walletNotesMessage,
  setUpWalletNotes,
  openWalletNotes,
  passkeyWalletNotes,
  walletRootFromSignature,
  walletNoteKeys,
  lowSSignature,
  WalletNotesError,
  walletNoteSource,
  installWalletNotes,
  changeMemoIv,
  changeFromMemoIv,
  CHANGE_IV_LIMIT,
  scanWalletNotes,
  setNoteSecretSource,
  noteSecretFor,
  noteSecretSource,
  buildTransferWitness,
  makeBoundNotePoseidon,
  noteCommitmentPoseidon,
  noteNullifierPoseidon,
  randomSecretField,
  IncrementalMerkleTreePoseidon,
  fieldToHex,
  hexToField,
  generateReceiveKey,
  sealToReceiveTag,
  openSealedTicket,
  sealedTicketIv,
  encodeNotePackage,
  NATIVE_ASSET,
} from "../dist/index.js";

let checks = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
  checks++;
}
async function rejects(fn, code, msg) {
  try {
    await fn();
  } catch (e) {
    assert(e instanceof WalletNotesError && e.code === code, `${msg}: got ${e?.code ?? e?.message}`);
    return;
  }
  assert(false, `${msg}: did not throw`);
}

// ── fixed inputs ──
// A well-known test key (published in many wallet docs). Never fund it.
const PK = "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";
const OTHER_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const account = privateKeyToAccount(PK);
const other = privateKeyToAccount(OTHER_PK);
const signerOf = (acct) => ({ address: acct.address, sign: (message) => acct.signMessage({ message }) });
const CHAIN = 4663;
const VAULT = "0x39e28cde55cab798874746ac52cb4b5cc99a0194";
const USDC = "0x0000000000000000000000000000000000000c0c";

// ── 1. vectors ──
const VECTORS = {
  address: "0x2c7536E3605D9C16a7a3D7b1898e529396a65c23",
  signature:
    "0x78e75be58bd44886c4c6e5797e92fe94ccbc06278106068eac73443dc94534914d89c1f08fb7ad8fcb0ddf2e91d7819552d2b1a865540c7989c1cc935d5ab61c1c",
  root: "7e52d7c11b07aa2f159008df058cde5da2bda333078db88a83328c4d803f4a50",
  check: "0x5e93dfa1a84cba87616b4a88fb2e2745",
  deposit0: "0x00742766b62c7814ba509088c5b101586f7c3ab7b510c6d06a1369dcdb66c6c3",
  deposit1: "0x0031029ae96cb518e645f4e86629bae9366238e633f3fcfeea916abd13757ba0",
  output_1234567890_k1: "0x00b320e296e149331d459b744df8c060f71a108138c93ba10a8c2183786bb749",
  receive0_d: "FVS8aozzXh3lfD3GL2HGbaNqkLXc1bArf47lOEwVpAE",
  receive0_x: "Hg3SS4QsifPCQxp3TuO9l2n7MqHeyfU3F2N_Kv_YVz0",
  receive0_classic:
    "gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEHg3SS4QsifPCQxp3TuO9l2n7MqHeyfU3F2N_Kv_YVz1b9sJDq2NliBhlqjJOr9tb4YH9MOZMoubrE7JLfhbG2A",
  receive0_mlkem_start: "-W4whdOLlJZDIAiVxI7Y",
  changePad_42: "de8b5ab163b383e7c2429796",
};
const hex = (b) => Buffer.from(b).toString("hex");

assert(account.address === VECTORS.address, "test key's address");
const message = walletNotesMessage(account.address);
assert(message.startsWith("www.gloam.trade wants you to sign in with your Ethereum account:\n0x2c7536E3605D9C16a7a3D7b1898e529396a65c23\n"), "message names the host and the address");
assert(message.includes("\nNonce: gloamwalletnotes1\nIssued At: 2026-12-11T00:00:00.000Z"), "message has its fixed nonce and time");
assert(walletNotesMessage(account.address.toLowerCase()) === message, "message is the same for any case of the address");
assert(!message.includes("—"), "no em dash in the message");
const sig = await account.signMessage({ message });
assert(sig === VECTORS.signature, `vector: signature ${sig}`);

const { keys, root } = await setUpWalletNotes(signerOf(account));
assert(hex(root) === VECTORS.root, `vector: root ${hex(root)}`);
assert(keys.check === VECTORS.check, `vector: check ${keys.check}`);
assert(keys.kind === "wallet" && keys.account === account.address.toLowerCase() && keys.accountIndex === 0, "keys name their root");
assert(fieldToHex(await keys.depositSecret(CHAIN, VAULT, 0)) === VECTORS.deposit0, "vector: deposit 0");
assert(fieldToHex(await keys.depositSecret(CHAIN, VAULT, 1)) === VECTORS.deposit1, "vector: deposit 1");
assert(fieldToHex(await keys.depositSecret(CHAIN, VAULT.toUpperCase().replace("0X", "0x"), 0)) === VECTORS.deposit0, "a vault's case doesn't matter");
assert(fieldToHex(await keys.outputSecret(CHAIN, VAULT, 1234567890n, 1)) === VECTORS.output_1234567890_k1, "vector: output");
const rk0 = await keys.receiveKey(0);
assert(rk0.privateJwk.d === VECTORS.receive0_d && rk0.privateJwk.x === VECTORS.receive0_x, "vector: receive key 0");
assert(rk0.classicTag === VECTORS.receive0_classic, "vector: classic Gloam address 0");
assert(rk0.tag.startsWith("gloamr2.") && rk0.mlkemSeed.startsWith(VECTORS.receive0_mlkem_start), "vector: ML-KEM seed 0");
assert(hex(await keys.changePad(CHAIN, VAULT, 42n)) === VECTORS.changePad_42, "vector: change pad");

// separation: every label makes its own value
const seen = new Set([
  fieldToHex(await keys.depositSecret(CHAIN, VAULT, 0)),
  fieldToHex(await keys.depositSecret(CHAIN + 1, VAULT, 0)),
  fieldToHex(await keys.depositSecret(CHAIN, "0x89d3042390204f57b8b4F8949D3c2203E4002164", 0)),
  fieldToHex(await keys.outputSecret(CHAIN, VAULT, 1234567890n, 0)),
  fieldToHex(await keys.outputSecret(CHAIN, VAULT, 1234567890n, 1)),
  fieldToHex(await keys.outputSecret(CHAIN, VAULT, 1234567891n, 1)),
]);
assert(seen.size === 6, "chain, vault, index, nullifier and k each change the secret");
const root1 = await walletRootFromSignature({ address: account.address, signature: sig, accountIndex: 1 });
const slot1 = await walletNoteKeys(root1, { kind: "wallet", account: account.address, accountIndex: 1 });
assert(fieldToHex(await slot1.depositSecret(CHAIN, VAULT, 0)) !== VECTORS.deposit0 && slot1.check !== keys.check, "another account number is another set of keys");
const asPasskey = await walletNoteKeys(root, { kind: "passkey", account: account.address });
assert((await asPasskey.depositSecret(CHAIN, VAULT, 0)) === (await keys.depositSecret(CHAIN, VAULT, 0)), "keys depend on the root, not the label of its kind");
const otherRoot = await walletRootFromSignature({ address: other.address, signature: sig });
assert(hex(otherRoot) !== hex(root), "the address is part of the root");
const rk1 = await keys.receiveKey(1);
assert(rk1.tag !== rk0.tag && rk1.privateJwk.d !== rk0.privateJwk.d && rk1.mlkemSeed !== rk0.mlkemSeed, "each receive index is its own key");
assert((await keys.receiveKey(0)).tag === rk0.tag, "a receive key is the same every time");

// the derived P-256 key is a real key pair: Web Crypto agrees, and a seal opens
{
  const mine = await crypto.subtle.importKey("jwk", { ...rk0.privateJwk }, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const pubFromSpki = await crypto.subtle.importKey("spki", rk0.spki, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const peer = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const a = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peer.publicKey }, mine, 256));
  const b = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: pubFromSpki }, peer.privateKey, 256));
  assert(hex(a) === hex(b), "derived P-256 public point matches its scalar (ECDH agrees)");
  const sealed = await sealToReceiveTag("hello", rk0.tag);
  assert((await openSealedTicket(sealed, rk0)) === "hello", "a ticket sealed to the derived post-quantum address opens with the derived key");
  const sealedClassic = await sealToReceiveTag("hi", rk0.classicTag);
  assert((await openSealedTicket(sealedClassic, rk0)) === "hi", "and to the classic address");
}

// ── 2. signers that can't be a backup ──
const { secp256k1 } = await import(
  pathToFileURL(createRequire(createRequire(import.meta.url).resolve("viem")).resolve("@noble/curves/secp256k1")).href
);
const randomSigner = {
  address: account.address,
  async sign(m) {
    const s = secp256k1.sign(hashMessage(m).slice(2), PK.slice(2), { lowS: true, extraEntropy: true });
    return serializeSignature({ r: `0x${s.r.toString(16).padStart(64, "0")}`, s: `0x${s.s.toString(16).padStart(64, "0")}`, yParity: s.recovery });
  },
};
assert((await randomSigner.sign("x")) !== (await randomSigner.sign("x")), "the random signer really is random");
await rejects(() => setUpWalletNotes(randomSigner), "not_steady", "a wallet that signs differently each time is refused");

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const highS = (sigHex) => {
  const r = sigHex.slice(2, 66);
  const s = BigInt(`0x${sigHex.slice(66, 130)}`);
  const v = parseInt(sigHex.slice(130, 132), 16);
  return `0x${r}${(N - s).toString(16).padStart(64, "0")}${(v === 27 ? 28 : 27).toString(16)}`;
};
let flip = false;
const flippingSigner = {
  address: account.address,
  async sign(m) {
    const s = await account.signMessage({ message: m });
    flip = !flip;
    return flip ? highS(s) : s;
  },
};
assert(hex(lowSSignature(highS(sig))) === hex(lowSSignature(sig)), "a high-s twin reads as the same signature");
const flipped = await setUpWalletNotes(flippingSigner);
assert(flipped.keys.check === keys.check, "a wallet that writes s high one time and low the next makes the same root");
const compact = serializeSignature({ r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}`, yParity: 1, to: "hex" });
assert(lowSSignature(`0x${compact.slice(2, 130)}`) !== null, "a 64-byte (EIP-2098) signature reads");

const notMine = { address: account.address, sign: (m) => other.signMessage({ message: m }) };
await rejects(() => setUpWalletNotes(notMine), "not_plain", "a signature by another key (a smart account's owner) is refused");
const wrapped = { address: account.address, sign: async () => `0x${"00".repeat(32)}${sig.slice(2)}${"6492".repeat(16)}` };
await rejects(() => setUpWalletNotes(wrapped), "not_plain", "a wrapped (ERC-6492 style) signature is refused");
await rejects(() => walletRootFromSignature({ address: account.address, signature: "0x1234" }), "not_plain", "a short signature makes no root");
let calls = 0;
const counted = { address: account.address, sign: (m) => (calls++, account.signMessage({ message: m })) };
await setUpWalletNotes(counted);
assert(calls === 2, "setting up signs twice");

// ── 3. the check: a different root never makes a note ──
await rejects(() => setUpWalletNotes(signerOf(other), { check: keys.check }), "mismatch", "another wallet's root is caught by the stored check");
await rejects(() => openWalletNotes(signerOf(account), { check: "0x00000000000000000000000000000000" }), "mismatch", "a root that doesn't match the stored check is refused");
calls = 0;
const reopened = await openWalletNotes(counted, { check: keys.check });
assert(calls === 1 && reopened.keys.check === keys.check, "opening again with the stored check signs once");
const prf = new Uint8Array(32).fill(7);
const pk1 = await passkeyWalletNotes({ account: account.address, prf });
const pk2 = await passkeyWalletNotes({ account: account.address, prf, check: pk1.keys.check });
assert(pk1.keys.check === pk2.keys.check && pk1.keys.kind === "passkey", "a passkey root is the same every time");
assert(pk1.keys.check !== keys.check, "a passkey root is not the wallet root");
await rejects(() => passkeyWalletNotes({ account: account.address, prf: new Uint8Array(32).fill(8), check: pk1.keys.check }), "mismatch", "another passkey is caught by the stored check");
// the source refuses to make notes when its keys turn out wrong
{
  const source = walletNoteSource({
    keys: async () => {
      throw new WalletNotesError("mismatch", "mismatch");
    },
  });
  setNoteSecretSource(source);
  let stopped = false;
  try {
    await noteSecretFor({ kind: "output", spent: 5n, k: 1, chainId: CHAIN, pool: VAULT });
  } catch (e) {
    stopped = e.code === "mismatch";
  }
  assert(stopped, "a source whose keys fail stops the note (no random fallback)");
  setNoteSecretSource(null);
}

// ── 4. derived values look random ──
{
  const ones = new Array(248).fill(0);
  const COUNT = 1000;
  let inRange = true;
  for (let i = 0; i < COUNT; i++) {
    const v = await keys.depositSecret(CHAIN, VAULT, i);
    inRange &&= v > 0n && v < 1n << 248n;
    for (let b = 0; b < 248; b++) if ((v >> BigInt(b)) & 1n) ones[b]++;
  }
  assert(inRange, "every secret is in [1, 2^248), the range random secrets come from");
  const worst = Math.max(...ones.map((c) => Math.abs(c / COUNT - 0.5)));
  assert(worst < 0.07, `every bit is set about half the time (worst off by ${worst.toFixed(3)})`);
  const ivs = [];
  for (let i = 0; i < 300; i++) ivs.push(await changeMemoIv(keys, { chainId: CHAIN, pool: VAULT, changeCommitment: BigInt(i + 1), changeAmount: 1_000_000n }));
  const ivOnes = new Array(96).fill(0);
  for (const iv of ivs) for (let b = 0; b < 96; b++) if ((iv[b >> 3] >> (b & 7)) & 1) ivOnes[b]++;
  const ivWorst = Math.max(...ivOnes.map((c) => Math.abs(c / ivs.length - 0.5)));
  assert(ivWorst < 0.12, `an IV carrying the same small change still looks random (worst bit ${ivWorst.toFixed(3)})`);
  assert(new Set(ivs.map(hex)).size === ivs.length, "no two IVs repeat");
}
// the IV round trip, and the limit
{
  const iv = await changeMemoIv(keys, { chainId: CHAIN, pool: VAULT, changeCommitment: 99n, changeAmount: 123456789n });
  assert((await changeFromMemoIv(keys, { chainId: CHAIN, pool: VAULT, changeCommitment: 99n, iv })) === 123456789n, "the change comes back out of the IV");
  assert((await changeMemoIv(keys, { chainId: CHAIN, pool: VAULT, changeCommitment: 99n, changeAmount: CHANGE_IV_LIMIT })) === null, "a change too large for the IV is not carried");
  const tag = (await generateReceiveKey()).tag;
  const sealed = await sealToReceiveTag("x", tag, { iv });
  assert(hex(sealedTicketIv(sealed)) === hex(iv), "the IV sits in the sealed ticket where the scan reads it");
  const classic = (await generateReceiveKey({ postQuantum: false }).catch(() => null)) ?? null;
  if (classic && classic.tag.startsWith("gloamr1.")) {
    const s2 = await sealToReceiveTag("x", classic.tag, { iv });
    assert(hex(sealedTicketIv(s2)) === hex(iv), "and in a classic ticket");
  }
}

// ── 5. the source in the witness ──
assert(noteSecretSource() === null, "no source by default");
const tree0 = new IncrementalMerkleTreePoseidon();
const s0 = await randomSecretField();
const c0 = await noteCommitmentPoseidon(s0, 100n, USDC);
await tree0.insert(c0);
const path0 = await tree0.path(0);
const nul0 = await noteNullifierPoseidon(s0, c0);
{
  // flag off: two identical sends make different notes, as before
  const a = await buildTransferWitness({ secretHex: fieldToHex(s0), amountIn: 100n, amountPay: 30n, asset: USDC, path: path0 });
  const b = await buildTransferWitness({ secretHex: fieldToHex(s0), amountIn: 100n, amountPay: 30n, asset: USDC, path: path0 });
  assert(a.changeNote.secret !== b.changeNote.secret && a.paymentNote.secret !== b.paymentNote.secret, "no source: secrets are random");
}
const uninstall = installWalletNotes({ keys, nextDepositIndex: async () => 0 });
{
  const w = await buildTransferWitness({ secretHex: fieldToHex(s0), amountIn: 100n, amountPay: 30n, asset: USDC, path: path0, chainId: CHAIN, pool: VAULT });
  assert(hexToField(w.changeNote.secret) === (await keys.outputSecret(CHAIN, VAULT, nul0, 1)), "the change is output 1 of the spent note");
  const w2 = await buildTransferWitness({ secretHex: fieldToHex(s0), amountIn: 100n, amountPay: 30n, asset: USDC, path: path0, chainId: CHAIN, pool: VAULT });
  assert(w2.paymentNote.secret !== w.paymentNote.secret, "a payment to someone else stays random");
  const self = await buildTransferWitness({ secretHex: fieldToHex(s0), amountIn: 100n, amountPay: 30n, asset: USDC, path: path0, chainId: CHAIN, pool: VAULT, toSelf: true });
  assert(hexToField(self.paymentNote.secret) === (await keys.outputSecret(CHAIN, VAULT, nul0, 0)), "a payment to self is output 0 of the spent note");
  const seeded = await buildTransferWitness({ secretHex: fieldToHex(s0), amountIn: 100n, amountPay: 30n, asset: USDC, path: path0, chainId: CHAIN, pool: VAULT, toSelf: true, paySeed: "0x0102030405060708090a0b0c0d0e0f10" });
  assert(seeded.paymentNote.seed && hexToField(seeded.paymentNote.secret) !== (await keys.outputSecret(CHAIN, VAULT, nul0, 0)), "a claim-link seed still wins");
  const noNet = await buildTransferWitness({ secretHex: fieldToHex(s0), amountIn: 100n, amountPay: 30n, asset: USDC, path: path0 });
  const noNet2 = await buildTransferWitness({ secretHex: fieldToHex(s0), amountIn: 100n, amountPay: 30n, asset: USDC, path: path0 });
  assert(noNet.changeNote.secret !== noNet2.changeNote.secret, "a source that can't tell the vault falls back to random");
  const dep = await noteSecretFor({ kind: "deposit", chainId: CHAIN, pool: VAULT });
  assert(dep === (await keys.depositSecret(CHAIN, VAULT, 0)), "a deposit takes the source's index");
  const bound = await makeBoundNotePoseidon(5n, USDC, dep);
  assert(bound.secretField === dep, "makeBoundNotePoseidon takes a given secret");
}
uninstall();
assert(noteSecretSource() === null, "uninstalling clears the source");

// ── 6. a fresh device rebuilds the balance from the chain ──
/*
 * A small chain in one vault: the account (wallet keys), B (random notes) and C
 * (a payee). Every event is built the way the app builds it.
 */
const chain = { shields: [], transfers: [], unshields: [], memos: [] };
const tree = new IncrementalMerkleTreePoseidon();
let block = 100n;
let leaf = 0;
const tx = () => `0x${(++block).toString(16).padStart(64, "0")}`;
async function shield(from, secret, amount, asset) {
  const commitment = fieldToHex(await noteCommitmentPoseidon(secret, amount, asset));
  const t = tx();
  chain.shields.push({ commitment, asset, amount, leafIndex: leaf++, from, tx: t, block, logIndex: 0 });
  await tree.insert(hexToField(commitment));
  return { secret, amount, asset, commitment };
}
async function transfer(note, w) {
  const t = tx();
  const n = fieldToHex(w.publicInputs.nullifier);
  chain.transfers.push({ nullifier: n, commitments: [w.paymentNote.commitment, w.changeNote.commitment], tx: t, block, logIndex: 0 });
  await tree.insert(w.publicInputs.newCommitment0);
  await tree.insert(w.publicInputs.newCommitment1);
  leaf += 2;
  return t;
}
async function spend(note, amountPay, opts = {}) {
  const path = await tree.path(leafOf(note.commitment));
  const w = await buildTransferWitness({
    secretHex: fieldToHex(note.secret),
    amountIn: note.amount,
    amountPay,
    asset: note.asset,
    path,
    chainId: CHAIN,
    pool: VAULT,
    ...opts,
  });
  assert(w.blocker === null, `spend builds: ${w.blocker}`);
  return w;
}
function leafOf(commitment) {
  const s = chain.shields.find((x) => x.commitment === commitment);
  if (s) return s.leafIndex;
  let at = 0;
  // leaves are in insert order: walk shields and transfers by block
  const ins = [...chain.shields.map((x) => ({ b: x.block, c: [x.commitment] })), ...chain.transfers.map((x) => ({ b: x.block, c: x.commitments }))].sort((a, b) => (a.b < b.b ? -1 : 1));
  for (const i of ins) for (const c of i.c) {
    if (c === commitment) return at;
    at++;
  }
  throw new Error("not on chain");
}
const asNote = (exp, asset) => ({ secret: hexToField(exp.secret), amount: BigInt(exp.amountWei), asset: exp.asset ?? asset, commitment: exp.commitment });
const A = account.address;
const B = other.address;
const payeeC = await generateReceiveKey();
let depositIndex = 0;
const install = () => installWalletNotes({ keys, nextDepositIndex: async () => depositIndex++ });

const off = install();
// 1. deposits
const d0 = await shield(A, await noteSecretFor({ kind: "deposit", chainId: CHAIN, pool: VAULT }), 100_000000n, USDC); // index 0
await shield(B, await randomSecretField(), 50_000000n, USDC);
const d1 = await shield(A, await noteSecretFor({ kind: "deposit", chainId: CHAIN, pool: VAULT }), 7n * 10n ** 18n, NATIVE_ASSET); // index 1
// 2. a payment of 30 to C's Gloam address, the change (70) carried in the ticket's IV
const pay = await spend(d0, 30_000000n);
{
  const iv = await changeMemoIv(keys, { chainId: CHAIN, pool: VAULT, changeCommitment: pay.changeNote.commitment, changeAmount: 70_000000n });
  const plain = encodeNotePackage({ pool: VAULT, asset: USDC, amountWei: "30000000", secret: pay.paymentNote.secret, commitment: pay.paymentNote.commitment, chainId: CHAIN });
  const sealed = await sealToReceiveTag(plain, payeeC.tag, { iv });
  const t = await transfer(d0, pay);
  chain.memos.push({ commitment: pay.paymentNote.commitment, memo: sealed, tx: t, block });
}
const change70 = asNote(pay.changeNote, USDC);
// 3. a partial cash out of 20: a split to self, then the 20 unshielded
const split = await spend(change70, 20_000000n, { toSelf: true });
await transfer(change70, split);
chain.unshields.push({ nullifier: split.paymentNote.nullifier, asset: USDC, to: A, amount: 20_000000n, tx: tx(), block, logIndex: 0 });
const note50 = asNote(split.changeNote, USDC);
// 4. B pays the account 12 at its derived Gloam address (receive key 1, a second
//    address). B's device has no wallet notes, so the source is off for B's send.
off();
const bNote = await shield(B, await randomSecretField(), 40_000000n, USDC);
const bPay2 = await buildTransferWitness({ secretHex: fieldToHex(bNote.secret), amountIn: 40_000000n, amountPay: 12_000000n, asset: USDC, path: await tree.path(leafOf(bNote.commitment)) });
{
  const plain = encodeNotePackage({ pool: VAULT, asset: USDC, amountWei: "12000000", secret: bPay2.paymentNote.secret, commitment: bPay2.paymentNote.commitment, chainId: CHAIN, note: "invoice 7" });
  const sealed = await sealToReceiveTag(plain, rk1.tag);
  const t = await transfer(bNote, bPay2);
  chain.memos.push({ commitment: bPay2.paymentNote.commitment, memo: sealed, tx: t, block });
}
const off2 = install();
// 5. the account sweeps the 12 into a note of its own (all of it to output 0, change 0)
const received = asNote(bPay2.paymentNote, USDC);
const sweep = await spend(received, 12_000000n, { toSelf: true });
await transfer(received, sweep);
// 6. a claim-link payment of 5 from the 50: no ticket, so the change (45) is not on the board
const link = await spend(note50, 5_000000n, { paySeed: "0x0102030405060708090a0b0c0d0e0f11" });
await transfer(note50, link);
// 7. index 2 is taken and never used (a deposit that failed), then index 3 is used
depositIndex++;
const d3 = await shield(A, await noteSecretFor({ kind: "deposit", chainId: CHAIN, pool: VAULT }), 9_000000n, USDC);
// 8. a random note from before wallet notes, spent after: its change is derived from its nullifier
off2();
const old = await shield(A, await randomSecretField(), 10_000000n, USDC);
const off3 = install();
const oldPay = await spend(old, 4_000000n);
{
  const iv = await changeMemoIv(keys, { chainId: CHAIN, pool: VAULT, changeCommitment: oldPay.changeNote.commitment, changeAmount: 6_000000n });
  const plain = encodeNotePackage({ pool: VAULT, asset: USDC, amountWei: "4000000", secret: oldPay.paymentNote.secret, commitment: oldPay.paymentNote.commitment, chainId: CHAIN });
  const sealed = await sealToReceiveTag(plain, payeeC.tag, { iv });
  const t = await transfer(old, oldPay);
  chain.memos.push({ commitment: oldPay.paymentNote.commitment, memo: sealed, tx: t, block });
}
off3();
// and someone else's deposit made with the same amount as one of the account's, and noise on the board
await shield(B, await randomSecretField(), 9_000000n, USDC);
chain.memos.push({ commitment: chain.transfers[0].commitments[0], memo: "not a ticket", tx: null, block: null });

// the fresh device: nothing but the wallet
const fresh = (await setUpWalletNotes(signerOf(account))).keys;
const scan = await scanWalletNotes({ keys: fresh, chainId: CHAIN, pool: VAULT, events: chain });
const bal = (asset) => scan.balances[asset.toLowerCase()] ?? 0n;
const has = (c) => scan.notes.find((n) => n.commitment.toLowerCase() === c.toLowerCase());
assert(has(d0.commitment)?.origin === "deposit" && has(d0.commitment).spent, "deposit 0 found and seen spent");
assert(has(d1.commitment)?.index === 1 && !has(d1.commitment).spent, "deposit 1 found, unspent");
assert(has(d3.commitment)?.index === 3, "deposit 3 found past the unused index 2");
assert(has(pay.changeNote.commitment)?.amount === 70_000000n, "a payment's change read from its ticket's IV");
assert(!has(pay.paymentNote.commitment), "the payment to C is not the account's");
assert(has(split.paymentNote.commitment)?.amount === 20_000000n && has(split.paymentNote.commitment).spentBy === "unshield", "a cash-out split's part read from the cash out");
assert(has(split.changeNote.commitment)?.amount === 50_000000n, "the split's change: the note less the part cashed out");
const r = has(bPay2.paymentNote.commitment);
assert(r?.origin === "received" && r.receive.index === 1 && r.receive.note === "invoice 7" && r.spent, "a payment to the second Gloam address found (and seen swept)");
assert(has(sweep.paymentNote.commitment)?.amount === 12_000000n && !has(sweep.paymentNote.commitment).spent, "the sweep's note: all of the payment");
assert(scan.nextReceiveIndex === 2, "the next Gloam address is index 2");
assert(scan.nextDepositIndex === 4, `the next deposit index is 4 (got ${scan.nextDepositIndex})`);
assert(scan.unread.length === 1 && scan.unread[0].commitment.toLowerCase() === link.changeNote.commitment.toLowerCase() && scan.unread[0].atMost === 50_000000n, "a claim-link payment's change is listed as unread, at most the note it came from");
assert(!has(old.commitment) && !has(oldPay.changeNote.commitment), "a random note and its change are not found without help");
assert(bal(USDC) === 12_000000n + 9_000000n, `USDC balance from the chain alone (got ${bal(USDC)})`);
assert(bal(NATIVE_ASSET) === 7n * 10n ** 18n, "ETH balance from the chain alone");
assert(scan.unspent.every((n) => n.amount > 0n), "no empty notes in the balance");

// with the round-amount search, the link's change is read too
const searched = await scanWalletNotes({ keys: fresh, chainId: CHAIN, pool: VAULT, events: chain, amountSearch: 2000 });
assert(searched.unread.length === 0 && searched.notes.some((n) => n.commitment.toLowerCase() === link.changeNote.commitment.toLowerCase() && n.amount === 45_000000n), "a round payment's change is found by the amount search");

// mixed: the random note given (from the device or the backup), or found by its change on the board
const withKnown = await scanWalletNotes({ keys: fresh, chainId: CHAIN, pool: VAULT, events: chain, known: [{ secret: fieldToHex(old.secret), amount: old.amount, asset: USDC }] });
assert(withKnown.notes.find((n) => n.commitment === old.commitment)?.spent, "a known random note is followed to its spend");
assert(withKnown.unspent.some((n) => n.commitment.toLowerCase() === oldPay.changeNote.commitment.toLowerCase() && n.amount === 6_000000n), "and its derived change is found");
const withOrphans = await scanWalletNotes({ keys: fresh, chainId: CHAIN, pool: VAULT, events: chain, orphans: true });
assert(withOrphans.unspent.some((n) => n.commitment.toLowerCase() === oldPay.changeNote.commitment.toLowerCase() && n.amount === 6_000000n), "a derived change of a random note is found on the board alone");

// another wallet finds nothing
const stranger = (await setUpWalletNotes(signerOf(other))).keys;
const none = await scanWalletNotes({ keys: stranger, chainId: CHAIN, pool: VAULT, events: chain, orphans: true, depositors: "any" });
assert(none.notes.length === 0 && none.unread.length === 0, "another wallet's keys find none of the account's notes");

// spend a found note: its secret and the chain's tree make a witness that opens the leaf
{
  const n = scan.unspent.find((x) => x.commitment.toLowerCase() === sweep.paymentNote.commitment.toLowerCase());
  assert(n.leafIndex === leafOf(sweep.paymentNote.commitment), "the scan places the note in the tree");
  const path = await tree.path(n.leafIndex);
  const w = await buildTransferWitness({ secretHex: n.secret, amountIn: n.amount, amountPay: 2_000000n, asset: n.asset, path });
  assert(w.checks.commitmentMatches && w.checks.amountsOk && w.blocker === null, "a found note spends: its witness opens the leaf");
  assert(fieldToHex(w.publicInputs.nullifier).toLowerCase() === n.nullifier.toLowerCase(), "with the nullifier the scan gave");
}

// ── 7. the deposit gap limit ──
{
  const g = { shields: [], transfers: [], unshields: [] };
  let li = 0;
  for (const j of [0, 21]) {
    const secret = await keys.depositSecret(CHAIN, VAULT, j);
    g.shields.push({ commitment: fieldToHex(await noteCommitmentPoseidon(secret, 1n, USDC)), asset: USDC, amount: 1n, leafIndex: li++, from: A });
  }
  const near = await scanWalletNotes({ keys, chainId: CHAIN, pool: VAULT, events: g, depositGap: 20 });
  assert(near.notes.length === 1 && near.nextDepositIndex === 1, "a deposit more than the gap past the last one is not reached");
  const far = await scanWalletNotes({ keys, chainId: CHAIN, pool: VAULT, events: g, depositGap: 21 });
  assert(far.notes.length === 2 && far.nextDepositIndex === 22, "a wider gap reaches it");
  const notFrom = await scanWalletNotes({ keys, chainId: CHAIN, pool: VAULT, events: g, depositors: [B] });
  assert(notFrom.notes.length === 0, "only the named depositors' deposits are tried");
}

console.log(`walletNotes self-test: ${checks} checks passed`);
