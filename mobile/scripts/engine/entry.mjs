/**
 * The money engine: the parts of @gloamtrade/sdk the phone runs inside its hidden
 * WebView (src/money/prover), where WebAssembly exists and Hermes has none.
 * Bundled by scripts/vendor-engine.mjs into one script; never part of the app's
 * own JavaScript bundle.
 *
 * Every answer stays on the device: the WebView hands it back to the app over
 * postMessage, and nothing here talks to any server except to fetch the public
 * circuit files (checked against their fingerprints by the proving runner).
 *
 * Requests are high level ({ op, ... }); bigints travel as decimal strings.
 */
import {
  SDK_VERSION,
  buildPrivateSendIntent,
  buildUnshieldIntent,
  cashOutFeeLive,
  cashOutTargetProblem,
  cleanPaymentNote,
  createTreeSync,
  encodeNotePackage,
  decodeNotePackage,
  encodeShortClaim,
  decodeShortClaim,
  encodeShortRequest,
  buildReceiptWitness,
  buildFundsWitness,
  proofContext,
  cleanReceiptLabel,
  decodeShortRequest,
  shortClaimBodyIn,
  fieldToHex,
  gloamLeafSeed,
  hexToField,
  makeBoundNotePoseidon,
  networkForChainId,
  noteCommitmentPoseidon,
  noteNullifierPoseidon,
  packGroth16Proof,
  randomNoteSeed,
  relayBodyFor,
  sealToReceiveTag,
  toField,
  quoteSwap,
  buildSwapIntent,
  readSwapOutcome,
  buildSwapRefund,
  parseSwapRecovery,
  swapJson,
  swapRouterFor,
  vaultSwapAssets,
  isSwapAsset,
  SwapRefusedError,
  SWAP_ESCROW_INIT_CODE,
  refundAmountFor,
} from '@gloamtrade/sdk';
import { concatHex, createPublicClient, defineChain, encodeAbiParameters, encodeFunctionData, fallback, getContractAddress, http, keccak256, stringToBytes } from 'viem';

const HEX32 = /^0x[0-9a-fA-F]{1,64}$/;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const UINT = /^\d{1,78}$/;

function need(ok, what) {
  if (!ok) throw new Error(`Bad ${what}`);
}

/** A fresh note for a deposit: its secret is drawn here, on the device. */
async function makeNote(req) {
  need(UINT.test(req.amountWei) && BigInt(req.amountWei) > 0n, 'amount');
  need(ADDR.test(req.asset), 'asset');
  const n = await makeBoundNotePoseidon(BigInt(req.amountWei), req.asset);
  return { secret: n.secret, commitment: n.commitment, nullifier: n.nullifier };
}

/** The commitment and nullifier a secret opens for this amount and asset (a received payment, a check). */
async function openNote(req) {
  need(HEX32.test(req.secret), 'secret');
  need(UINT.test(req.amountWei), 'amount');
  need(ADDR.test(req.asset), 'asset');
  const secret = hexToField(req.secret);
  const c = await noteCommitmentPoseidon(secret, BigInt(req.amountWei), req.asset);
  const n = await noteNullifierPoseidon(secret, c);
  return { commitment: fieldToHex(c), nullifier: fieldToHex(n) };
}

/**
 * The deposit proof (shieldBound, audit C1): commitment == Poseidon(secret,
 * amount, asset). The circom input is built the way the SDK's
 * buildShieldBoundIntent builds it, and proved by the page's runner.
 */
async function proveShield(req) {
  need(HEX32.test(req.secret) && HEX32.test(req.commitment), 'note');
  need(UINT.test(req.amountWei), 'amount');
  need(ADDR.test(req.asset), 'asset');
  need(req.files && req.files.wasm && req.files.zkey, 'circuit files');
  const input = {
    commitment: hexToField(req.commitment).toString(),
    amount: BigInt(req.amountWei).toString(),
    asset: toField(BigInt(req.asset)).toString(),
    secret: hexToField(req.secret).toString(),
  };
  if (typeof window.gloamProve !== 'function') throw new Error('The prover is not loaded');
  const out = await window.gloamProve({ wasm: req.files.wasm, zkey: req.files.zkey, input });
  return { proofBytes: packGroth16Proof(out.proof), publicSignals: out.publicSignals, loadMs: out.loadMs, proveMs: out.proveMs };
}

// ---------------------------------------------------------------- spending (private send, cash out, secure)

/**
 * Each pool's tree, kept for as long as the page lives: the first path is one
 * request for gloam.trade's public leaf list (checked against the pool's own
 * root, the chain walked instead when it doesn't match), later ones read only
 * the blocks since. Nothing here is secret: the tree is public.
 */
const trees = new Map();

function clientOf(chainId, rpc) {
  need(Number.isInteger(chainId) && chainId > 0, 'network');
  // https only; a local fork (127.0.0.1) for the fork tests. The app's own networks are all https.
  need(Array.isArray(rpc) && rpc.length > 0 && rpc.every((u) => typeof u === 'string' && /^(https:\/\/|http:\/\/127\.0\.0\.1:\d+$)/.test(u)), 'RPC');
  const chain = defineChain({ id: chainId, name: String(chainId), nativeCurrency: { name: 'gas', symbol: 'gas', decimals: 18 }, rpcUrls: { default: { http: rpc } } });
  return createPublicClient({ chain, transport: fallback(rpc.map((u) => http(u, { timeout: 20_000, retryCount: 1 }))) });
}

function treeOf(req) {
  need(ADDR.test(req.pool), 'pool');
  const key = `${req.chainId}:${req.pool.toLowerCase()}`;
  let t = trees.get(key);
  if (!t) {
    const net = networkForChainId(req.chainId);
    t = createTreeSync(clientOf(req.chainId, req.rpc), { pool: req.pool, ...(net ? { seed: gloamLeafSeed(net.key) } : {}) });
    trees.set(key, t);
  }
  return t;
}

/** The note a spend starts from, checked: its secret, amount and asset open its commitment. */
async function spendNote(req) {
  const n = req.note;
  need(n && HEX32.test(n.secret) && HEX32.test(n.commitment), 'note');
  need(UINT.test(n.amountWei) && BigInt(n.amountWei) > 0n, 'note amount');
  need(ADDR.test(n.asset), 'note asset');
  const c = await noteCommitmentPoseidon(hexToField(n.secret), BigInt(n.amountWei), n.asset);
  need(fieldToHex(c).toLowerCase() === n.commitment.toLowerCase(), 'note (it does not open its commitment)');
  return n;
}

/**
 * The membership path of a note, or a refusal fit to show. A selftest may hand
 * in a path from a tree of its own (decimal strings); the app never does, and a
 * path that isn't the vault's only makes a proof the vault refuses.
 */
async function pathFor(req, commitment) {
  if (req.path) {
    const p = req.path;
    need(Array.isArray(p.pathElements) && p.pathElements.length === 20 && Array.isArray(p.pathIndices) && p.pathIndices.length === 20, 'path');
    need(BigInt(p.leaf) === hexToField(commitment), 'path (another leaf)');
    return { leafIndex: Number(p.leafIndex), leaf: BigInt(p.leaf), pathElements: p.pathElements.map((x) => BigInt(x)), pathIndices: p.pathIndices.map((x) => Number(x)), root: BigInt(p.root) };
  }
  const path = await treeOf(req).pathForCommitment(commitment);
  if (!path) throw new Error('This balance is not in the vault yet. Try again in a minute.');
  return path;
}

/** The SDK's injected prover, over the page's runner (snarkjs, files checked by fingerprint). */
function proverFor(files, timing) {
  need(files && files.wasm && files.zkey, 'circuit files');
  if (typeof window.gloamProve !== 'function') throw new Error('The prover is not loaded');
  return async (input) => {
    const out = await window.gloamProve({ wasm: files.wasm, zkey: files.zkey, input });
    timing.loadMs += out.loadMs;
    timing.proveMs += out.proveMs;
    return { proofBytes: packGroth16Proof(out.proof), publicSignals: out.publicSignals };
  };
}

const exportOf = (n) => ({ secret: n.secret, commitment: n.commitment, nullifier: n.nullifier, amountWei: String(n.amountWei), asset: n.asset, ...(n.seed ? { seed: n.seed } : {}) });

const utf8Hex = (text) => '0x' + Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * A private send from one note, as gloam.trade makes it (MoveView onPrivateSend,
 * lib/cashOutSplit, lib/claimSweep): the transfer proof over the note's path,
 * the payment and change notes, and the relay request.
 *
 *  kind "pay":   to someone; the payment's secret comes from a fresh 16-byte seed
 *                (short claim links). With a Gloam address, the payment is sealed
 *                to it and the memo-board message is ready to post once it lands.
 *  kind "self":  the cash-out split: the amount set aside as the owner's own note.
 *  kind "sweep": securing a received payment: all of it to a fresh note, zero change.
 */
async function proveSend(req) {
  const note = await spendNote(req);
  need(['pay', 'self', 'sweep'].includes(req.kind), 'kind');
  const amountIn = BigInt(note.amountWei);
  const amountPay = req.kind === 'sweep' ? amountIn : (need(UINT.test(req.amountPayWei), 'amount'), BigInt(req.amountPayWei));
  need(amountPay > 0n && amountPay <= amountIn, 'amount (more than this balance holds)');
  if (req.kind === 'pay' && req.tag != null) need(typeof req.tag === 'string' && req.tag.startsWith('gloamr1.'), 'Gloam address');
  need(!(req.asLink && (req.kind !== 'pay' || req.tag)), 'a link pays no Gloam address');
  const path = await pathFor(req, note.commitment);
  const timing = { loadMs: 0, proveMs: 0 };
  const intent = await buildPrivateSendIntent({
    secretHex: note.secret,
    amountInWei: amountIn,
    amountPayWei: amountPay,
    asset: note.asset,
    path,
    prove: proverFor(req.files, timing),
    poolAddress: req.pool,
    chainId: req.chainId,
    ...(req.kind === 'pay' ? { paySeed: randomNoteSeed().seed } : {}),
  });
  const [, root, nullifier, commitments] = intent.exec.args;
  const out = {
    relay: relayBodyFor(intent),
    root,
    nullifier,
    paymentCommitment: commitments[0],
    payment: exportOf(intent.paymentNote),
    change: exportOf(intent.changeNote),
    loadMs: timing.loadMs,
    proveMs: timing.proveMs,
  };
  // A claim link: the payment in a short link anyone can open (web lib/claimLink claimLinkFor, SDK encodeShortClaim).
  if (req.kind === 'pay' && req.asLink) {
    const text = typeof req.payNote === 'string' ? cleanPaymentNote(req.payNote) : '';
    const body = encodeShortClaim({
      pool: req.pool,
      asset: intent.paymentNote.asset,
      amountWei: String(intent.paymentNote.amountWei),
      secret: intent.paymentNote.secret,
      chainId: req.chainId,
      ...(text ? { note: text } : {}),
      ...(intent.paymentNote.seed ? { seed: intent.paymentNote.seed } : {}),
    });
    if (!body) throw new Error('This payment cannot be put in a link.');
    out.claimBody = body;
  }
  if (req.kind === 'pay' && req.tag) {
    const text = typeof req.payNote === 'string' ? cleanPaymentNote(req.payNote) : '';
    const pack = encodeNotePackage({
      pool: req.pool,
      asset: intent.paymentNote.asset,
      amountWei: String(intent.paymentNote.amountWei),
      secret: intent.paymentNote.secret,
      commitment: intent.paymentNote.commitment,
      chainId: req.chainId,
      ...(text ? { note: text } : {}),
      ...(intent.paymentNote.seed ? { seed: intent.paymentNote.seed } : {}),
    });
    const sealed = await sealToReceiveTag(pack, req.tag);
    out.sealed = sealed;
    out.memo = utf8Hex(sealed);
  }
  return out;
}

/** Why a cash out to `to` would be lost (the SDK's rule, with the app's own token list on top), or null. */
function cashOutProblem(req) {
  need(typeof req.to === 'string', 'address');
  if (!ADDR.test(req.to.trim())) return 'That is not a wallet address. It starts with 0x and has 40 characters after it.';
  const tokens = Array.isArray(req.tokens) ? req.tokens.filter((t) => ADDR.test(t)) : [];
  return cashOutTargetProblem(req.to, { chainId: req.chainId, pool: req.pool, payMemo: req.payMemo ?? null, tokens });
}

/**
 * A cash out of a whole note (the unshield proof binds the address and the
 * amount), with the vault's fee read live: what the vault keeps and what the
 * address receives.
 */
async function proveCashOut(req) {
  const note = await spendNote(req);
  const problem = cashOutProblem(req);
  if (problem) throw new Error(problem);
  const client = clientOf(req.chainId, req.rpc);
  const path = await pathFor(req, note.commitment);
  const timing = { loadMs: 0, proveMs: 0 };
  const intent = await buildUnshieldIntent({
    secretHex: note.secret,
    amountWei: BigInt(note.amountWei),
    asset: note.asset,
    to: req.to.trim(),
    path,
    prove: proverFor(req.files, timing),
    poolAddress: req.pool,
    chainId: req.chainId,
  });
  const fee = await cashOutFeeLive(client, req.pool, BigInt(note.amountWei));
  const [, root, nullifier] = intent.exec.args;
  return {
    relay: relayBodyFor(intent),
    root,
    nullifier,
    fee: { bps: fee.feeBps, fee: fee.fee.toString(), receives: fee.receives.toString() },
    loadMs: timing.loadMs,
    proveMs: timing.proveMs,
  };
}

/**
 * A pasted claim link (gloam.trade/c#<body>, or the body alone), read back with
 * its commitment and nullifier, so the app can check the vault and claim it.
 * Older long links (#claim=gloam1=...) open on gloam.trade.
 */
async function readClaim(req) {
  need(typeof req.text === 'string' && req.text.length > 0 && req.text.length < 4000, 'link');
  const text = req.text.trim();
  // An older long link (#claim=gloam1=...), or a code pasted on its own (gloam1. or gloam3.).
  const long = text.match(/#claim=([^\s]+)/);
  const bare = text.match(/^(gloam1|gloam3)[.=-][A-Za-z0-9=_.-]+$/);
  if (long || bare) {
    let code;
    try {
      code = codeFromLinkText(long ? decodeURIComponent(long[1]).trim() : text);
    } catch {
      throw new Error("That isn't a Gloam claim link. Paste the whole link.");
    }
    if (code.startsWith('gloam3.')) return readShort(code.slice('gloam3.'.length));
    if (!code.startsWith('gloam1.')) throw new Error('This link is locked or sealed. Open it on gloam.trade to claim it.');
    let pack;
    try {
      pack = decodeNotePackage(code);
    } catch {
      throw new Error('This claim link is cut off or damaged. Ask the sender to send it again.');
    }
    if (!pack.chainId) throw new Error("This link doesn't say its network. Open it on gloam.trade to claim it.");
    const commitment = fieldToHex(await noteCommitmentPoseidon(hexToField(pack.secret), BigInt(pack.amountWei), pack.asset));
    if (commitment.toLowerCase() !== String(pack.commitment).toLowerCase()) throw new Error('This claim link is cut off or damaged. Ask the sender to send it again.');
    const nullifier = fieldToHex(await noteNullifierPoseidon(hexToField(pack.secret), hexToField(commitment)));
    return {
      chainId: pack.chainId,
      pool: pack.pool,
      asset: pack.asset,
      amountWei: String(pack.amountWei),
      secret: pack.secret,
      commitment,
      nullifier,
      ...(pack.note ? { note: pack.note } : {}),
      ...(pack.seed ? { seed: pack.seed } : {}),
    };
  }
  const body = shortClaimBodyIn(text) ?? (/^[0-9A-Za-z]{20,}$/.test(text) ? text : null);
  if (!body) throw new Error("That isn't a Gloam claim link. Paste the whole link.");
  return readShort(body);
}

async function readShort(body) {
  const f = await decodeShortClaim(body);
  const nullifier = fieldToHex(await noteNullifierPoseidon(hexToField(f.secret), hexToField(f.commitment)));
  return { ...f, nullifier };
}

/** A payment request's short link body (web lib/paymentRequest buildShortPaymentRequestLink, SDK encodeShortRequest). */
function requestLink(req) {
  need(typeof req.to === 'string' && req.to.startsWith('gloamr1.'), 'Gloam address');
  need(Number.isInteger(req.chainId) && req.chainId > 0 && ADDR.test(req.asset) && Number.isInteger(req.decimals), 'coin');
  if (req.amount != null) need(/^\d+(\.\d+)?$/.test(req.amount), 'amount');
  const note = typeof req.note === 'string' ? cleanPaymentNote(req.note) : '';
  const body = encodeShortRequest({
    to: req.to,
    chainId: req.chainId,
    asset: req.asset,
    decimals: req.decimals,
    ...(req.amount ? { amount: req.amount } : {}),
    ...(note ? { note } : {}),
  });
  if (!body) throw new Error('This request cannot be put in a short link.');
  return { body };
}

/**
 * A pasted request link (gloam.trade/r#<body>) read back: who to pay, the
 * coin, and the amount in whole units when the app knows the coin's decimals.
 */
function readRequest(req) {
  need(typeof req.text === 'string' && req.text.length < 4000, 'link');
  const m = req.text.match(/\/r(?:#|%23)([0-9A-Za-z]{8,})/);
  if (!m) throw new Error("That isn't a Gloam request link.");
  const known = Array.isArray(req.tokens) ? req.tokens : [];
  try {
    return decodeShortRequest(m[1], (chainId, asset) => {
      const t = known.find((k) => k.chainId === chainId && String(k.asset).toLowerCase() === String(asset).toLowerCase());
      return t ? t.decimals : null;
    });
  } catch {
    throw new Error('This request link is cut off or damaged. Ask for it again.');
  }
}

/** A code as a link wrote it, back to the code (web lib/claimLink codeFromLinkText). */
function codeFromLinkText(s) {
  const unescape = { 1: '-', 2: '_', 3: '.' };
  const eq = s.match(/^(gloam1e|gloam2t|gloam1|gloam3)=(.*)$/s);
  if (eq) return eq[1] + '.' + eq[2].replace(/=([123])/g, (_, d) => unescape[d]);
  return s.replace(/^(gloam1e|gloam2t|gloam1)-/, '$1.');
}

/**
 * A proof of payment for a payment this account holds (gloam.trade's Prove >
 * Payment, web lib/proofs provePayment): the receipt circuit over the payment
 * note's path, for one named reader, until an expiry. It shows the payment was
 * made, never who made or got it. Returns the gloampay1: text the web encodes.
 */
async function provePayment(req) {
  const note = await spendNote(req);
  need(typeof req.verifier === 'string', 'who it is for');
  const verifier = cleanReceiptLabel(req.verifier);
  if (!verifier) throw new Error('Say who this proof is for.');
  if (Array.from(verifier).length > 64) throw new Error('Keep the name under 64 characters.');
  const now = Math.floor(Date.now() / 1000);
  need(Number.isSafeInteger(req.expiresAt) && req.expiresAt > now, 'expiry');
  const amount = BigInt(note.amountWei);
  const reveal = Boolean(req.reveal);
  const minAmount = reveal ? amount : req.minAmountWei != null ? (need(UINT.test(req.minAmountWei), 'minimum'), BigInt(req.minAmountWei)) : amount;
  if (minAmount <= 0n || minAmount > amount) throw new Error('The minimum must be between zero and the payment.');
  let path;
  let txHash = null;
  if (req.path) {
    path = await pathFor(req, note.commitment);
  } else {
    const synced = await treeOf(req).sync();
    const index = synced.indexByCommitment.get(note.commitment.toLowerCase());
    if (index === undefined) throw new Error('This payment is not in the vault yet. Try again in a minute.');
    const leaf = synced.leaves[index];
    if (leaf && leaf.leafIndex === index && leaf.kind !== 'transfer') {
      throw new Error("This balance came from a deposit, not a payment, so it can't be proven as one.");
    }
    txHash = leaf && leaf.leafIndex === index ? (leaf.txHash ?? null) : null;
    path = await synced.pathForLeaf(index);
    if (!path) throw new Error('This payment is not in the vault yet. Try again in a minute.');
  }
  const context = proofContext({ kind: 'payment', chainId: req.chainId, pool: req.pool, verifier, expiresAt: req.expiresAt });
  const w = await buildReceiptWitness({ secretHex: note.secret, amount, asset: note.asset, path, reveal, minAmount, context });
  if (w.blocker) throw new Error(w.blocker);
  need(req.files && req.files.wasm && req.files.zkey, 'circuit files');
  const out = await window.gloamProve({ wasm: req.files.wasm, zkey: req.files.zkey, input: w.circomInput });
  const record = {
    v: 1,
    kind: 'payment',
    chainId: req.chainId,
    pool: req.pool,
    verifier,
    expiresAt: req.expiresAt,
    asset: note.asset,
    commitment: note.commitment,
    amount: reveal ? amount.toString() : null,
    minAmount: minAmount.toString(),
    txHash,
    proof: out.proof,
    publicSignals: out.publicSignals,
  };
  return { text: 'gloampay1:' + toBase64(JSON.stringify(record)), verifier, loadMs: out.loadMs, proveMs: out.proveMs };
}

/**
 * A proof of funds (web lib/proofs proveFunds, Prove > Funds): "I hold at least
 * `threshold` of `asset`" from 1 to 4 unspent notes, over one synced tree, for one
 * named reader until an expiry. Each note's nullifier is public in it, so the
 * reader can check none is spent; nothing else about the notes shows. Returns the
 * gloamfunds1: text the web encodes.
 */
async function proveFunds(req) {
  need(Array.isArray(req.notes) && req.notes.length >= 1 && req.notes.length <= 4, 'notes (1 to 4)');
  const notes = [];
  for (const n of req.notes) notes.push(await spendNote({ note: n }));
  need(ADDR.test(req.asset) && notes.every((n) => n.asset.toLowerCase() === req.asset.toLowerCase()), 'one asset');
  need(UINT.test(req.thresholdWei) && BigInt(req.thresholdWei) > 0n, 'amount');
  need(typeof req.verifier === 'string', 'who it is for');
  const verifier = cleanReceiptLabel(req.verifier);
  if (!verifier) throw new Error('Say who this proof is for.');
  if (Array.from(verifier).length > 64) throw new Error('Keep the name under 64 characters.');
  const now = Math.floor(Date.now() / 1000);
  need(Number.isSafeInteger(req.expiresAt) && req.expiresAt > now, 'expiry');
  const threshold = BigInt(req.thresholdWei);
  const total = notes.reduce((s, n) => s + BigInt(n.amountWei), 0n);
  if (total < threshold) throw new Error('These balances add up to less than the amount you want to prove.');
  // One tree state for every note, so all paths share one root.
  let paths;
  if (Array.isArray(req.paths)) {
    need(req.paths.length === notes.length, 'paths');
    paths = await Promise.all(notes.map((n, i) => pathFor({ path: req.paths[i] }, n.commitment)));
  } else {
    const synced = await treeOf(req).sync();
    paths = await Promise.all(
      notes.map(async (n) => {
        const index = synced.indexByCommitment.get(n.commitment.toLowerCase());
        if (index === undefined) throw new Error('A balance is not in the vault yet. Wait for it to confirm, then try again.');
        const p = await synced.pathForLeaf(index);
        if (!p) throw new Error('Could not read the vault. Try again.');
        return p;
      }),
    );
  }
  const context = proofContext({ kind: 'funds', chainId: req.chainId, pool: req.pool, verifier, expiresAt: req.expiresAt });
  const w = await buildFundsWitness({ asset: req.asset, threshold, context, notes: notes.map((n, i) => ({ secretHex: n.secret, amount: BigInt(n.amountWei), path: paths[i] })) });
  if (w.blocker) throw new Error(w.blocker);
  // A spent note would fail at the verifier: say so now instead of making a dud.
  const nullifiers = w.publicInputs.nullifiers.filter((x) => x !== 0n).map((x) => fieldToHex(x));
  if (!req.path && !req.paths) {
    const client = clientOf(req.chainId, req.rpc);
    const spent = await Promise.all(nullifiers.map((x) => client.readContract({ address: req.pool, abi: IS_SPENT_ABI, functionName: 'isSpent', args: [x] })));
    if (spent.some(Boolean)) throw new Error('One of these balances was already spent. Refresh and try again.');
  }
  need(req.files && req.files.wasm && req.files.zkey, 'circuit files');
  const out = await window.gloamProve({ wasm: req.files.wasm, zkey: req.files.zkey, input: w.circomInput });
  if (out.publicSignals.length !== w.publicSignals.length || out.publicSignals.some((s, i) => s !== w.publicSignals[i])) {
    throw new Error('The proof did not come out as expected. Refresh and try again.');
  }
  const record = {
    v: 1,
    kind: 'funds',
    chainId: req.chainId,
    pool: req.pool,
    verifier,
    expiresAt: req.expiresAt,
    asset: req.asset,
    threshold: threshold.toString(),
    root: fieldToHex(w.publicInputs.root),
    nullifiers,
    proof: out.proof,
    publicSignals: out.publicSignals,
  };
  return { text: 'gloamfunds1:' + toBase64(JSON.stringify(record)), verifier, nullifiers, loadMs: out.loadMs, proveMs: out.proveMs };
}

const IS_SPENT_ABI = [{ type: 'function', name: 'isSpent', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] }];

/** Base64 of UTF-8 text (web lib/proofs toBase64). */
function toBase64(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

// ---------------------------------------------------------------- private swaps (web lib/vaultSwapRun, SDK swapIntent)

/** Quotes the phone showed, by id, so the swap is built against the price the person saw (the SDK takes the better of it and a fresh one). */
const quotes = new Map();

/** A refusal the phone can show, with what would pass (SDK SwapRefusedError). */
function stopOf(e) {
  return {
    code: e.code,
    message: e.message,
    ...(e.fitsIn != null ? { fitsIn: String(e.fitsIn) } : {}),
    ...(e.maxIn != null ? { maxIn: String(e.maxIn) } : {}),
    ...(e.floorUsd != null ? { floorUsd: e.floorUsd } : {}),
  };
}

/** The coins the current swap router takes on a network (lowercase), or none while swaps are off there. */
function swapAssets(req) {
  need(Number.isInteger(req.chainId), 'network');
  const r = swapRouterFor(req.chainId);
  if (!r) return { assets: [] };
  return { assets: vaultSwapAssets(req.chainId).filter((a) => isSwapAsset(req.chainId, a)).map((a) => a.toLowerCase()), router: r.address, routerVersion: r.version };
}

/**
 * What a swap of a whole note of `amountIn` gives now (SDK quoteSwap), held to the
 * SDK's stops on every network: impact, peg and the refund fitting the vault's
 * limit. A refusal comes back as `stop`, never thrown, so the phone can say what
 * would pass.
 */
async function swapQuote(req) {
  need(ADDR.test(req.assetIn) && ADDR.test(req.assetOut), 'coins');
  need(UINT.test(req.amountIn) && BigInt(req.amountIn) > 0n, 'amount');
  const client = clientOf(req.chainId, req.rpc);
  let q;
  try {
    q = await quoteSwap({ client, chainId: req.chainId, pool: req.pool, assetIn: req.assetIn, assetOut: req.assetOut, amountIn: BigInt(req.amountIn) });
  } catch (e) {
    if (e instanceof SwapRefusedError) return { stop: stopOf(e) };
    throw e;
  }
  const id = `${q.quotedAt}-${Math.floor(Math.random() * 1e9).toString(36)}`;
  quotes.set(id, q);
  while (quotes.size > 8) quotes.delete(quotes.keys().next().value);
  return {
    id,
    router: q.router,
    routerVersion: q.routerVersion,
    amountOut: String(q.plan.amountOut),
    feeBps: q.feeBps,
    impactBps: q.plan.impactBps ?? null,
    pegBps: q.plan.pegBps ?? null,
    warnings: q.warnings,
    stop: q.stop ? { code: q.stop.code, message: q.stop.message, ...(q.stop.maxIn != null ? { maxIn: String(q.stop.maxIn) } : {}), ...(q.stop.fitsIn != null ? { fitsIn: String(q.stop.fitsIn) } : {}) } : null,
    maxIn: q.limits.maxIn == null ? null : String(q.limits.maxIn),
    quotedAt: q.quotedAt,
  };
}

/**
 * A private swap of one whole note (SDK buildSwapIntent): the refund note and the
 * new note, the escrow checked against the router, and the three proofs (the
 * note's unshield to the escrow, both shields). Nothing is sent. The phone saves
 * both new notes before it hands `relay` to the Gloam relay.
 */
async function proveSwap(req) {
  const note = await spendNote(req);
  need(ADDR.test(req.assetOut), 'coin');
  need(req.files && req.files.shield && req.files.unshield, 'circuit files');
  const client = clientOf(req.chainId, req.rpc);
  const path = await pathFor(req, note.commitment);
  const timing = { loadMs: 0, proveMs: 0 };
  const given = typeof req.quoteId === 'string' ? quotes.get(req.quoteId) : undefined;
  let intent;
  try {
    intent = await buildSwapIntent({
      client,
      chainId: req.chainId,
      pool: req.pool,
      note: { secretHex: note.secret, amountWei: BigInt(note.amountWei), asset: note.asset },
      path,
      assetOut: req.assetOut,
      ...(given ? { quote: given } : {}),
      shieldProver: proverFor(req.files.shield, timing),
      unshieldProver: proverFor(req.files.unshield, timing),
    });
  } catch (e) {
    if (e instanceof SwapRefusedError) throw new Error(e.message);
    throw e;
  }
  const rec = intent.recovery;
  return {
    relay: { action: 'swap', ...swapJson(intent.relay.body) },
    wallet: { to: intent.wallet.to, data: intent.wallet.data },
    out: swapJson(rec.out),
    refund: swapJson(rec.refund),
    nullifier: rec.spent.nullifier,
    escrow: rec.escrow,
    info: swapJson(rec.info),
    recovery: swapJson(rec),
    amountOut: String(intent.plan.amountOut),
    routerVersion: intent.plan.routerVersion,
    deadline: intent.plan.deadline == null ? null : String(intent.plan.deadline),
    loadMs: timing.loadMs,
    proveMs: timing.proveMs,
  };
}

/**
 * Puts a swap's money waiting at its escrow back into the vault as its refund note
 * (SDK buildSwapRefund): the same router call, which turns into the refund once the
 * note is spent. Proves the refund note's shield again from its secret and finds the
 * vault's payment to the escrow. A refusal (nothing waiting, no room in the vault)
 * comes back as `stop`, never thrown.
 */
async function proveSwapRefund(req) {
  const rec = parseSwapRecovery(req.recovery);
  need(rec.chainId === req.chainId && ADDR.test(req.pool) && rec.pool.toLowerCase() === req.pool.toLowerCase(), 'network');
  const timing = { loadMs: 0, proveMs: 0 };
  let call;
  try {
    call = await buildSwapRefund(rec, { client: clientOf(rec.chainId, req.rpc), shieldProver: proverFor(req.files, timing) });
  } catch (e) {
    if (e instanceof SwapRefusedError) return { stop: stopOf(e) };
    throw e;
  }
  return {
    relay: { action: 'swap', ...swapJson(call.relay.body) },
    wallet: { to: call.wallet.to, data: call.wallet.data },
    loadMs: timing.loadMs,
    proveMs: timing.proveMs,
  };
}

/** Where a swap stands (SDK readSwapOutcome): swapped, refunded, waiting at its escrow, pending, reverted or closed. */
async function swapOutcome(req) {
  const rec = parseSwapRecovery(req.recovery);
  const out = await readSwapOutcome(clientOf(rec.chainId, req.rpc), rec);
  return { state: out.state, ...(out.held != null ? { held: String(out.held) } : {}) };
}

// ---------------------------------------------------------------- private name claims (web lib/nameClaim, lib/nameClaimRun)

/** What a claim's escrow is derived from (GloamNamesRegistrar.EscrowKey). */
const NAME_KEY = [
  { name: 'nullifier', type: 'bytes32' },
  { name: 'amount', type: 'uint256' },
  { name: 'nameHash', type: 'bytes32' },
  { name: 'keyX', type: 'bytes32' },
  { name: 'keyY', type: 'bytes32' },
  { name: 'holder', type: 'address' },
  { name: 'years_', type: 'uint256' },
  { name: 'refundCommitment', type: 'bytes32' },
  { name: 'refundAmount', type: 'uint256' },
];
const NAME_SPEND = [
  { name: 'proof', type: 'bytes' },
  { name: 'root', type: 'bytes32' },
  { name: 'nullifier', type: 'bytes32' },
  { name: 'amount', type: 'uint256' },
];
const NAME_CLAIM = [
  { name: 'name', type: 'string' },
  { name: 'keyX', type: 'bytes32' },
  { name: 'keyY', type: 'bytes32' },
  { name: 'holder', type: 'address' },
  { name: 'years_', type: 'uint256' },
];
const NAME_REFUND = [
  { name: 'proof', type: 'bytes' },
  { name: 'commitment', type: 'bytes32' },
  { name: 'amount', type: 'uint256' },
];
const REGISTRAR_ABI = [
  { type: 'function', name: 'escrowFor', stateMutability: 'view', inputs: [{ name: 'k', type: 'tuple', components: NAME_KEY }], outputs: [{ type: 'address' }] },
  {
    type: 'function',
    name: 'claim',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 's', type: 'tuple', components: NAME_SPEND },
      { name: 'c', type: 'tuple', components: NAME_CLAIM },
      { name: 'r', type: 'tuple', components: NAME_REFUND },
    ],
    outputs: [{ type: 'uint256' }],
  },
];
/** The refunding branch never reads the spend proof or root (web finishNameClaimRefund). */
const UNUSED_PROOF = '0x' + '00'.repeat(64);
const UNUSED_ROOT = '0x' + '00'.repeat(32);

function nameClaimOf(req) {
  need(ADDR.test(req.registrar) && ADDR.test(req.holder), 'registrar');
  need(typeof req.name === 'string' && /^[a-z0-9_]{3,20}$/.test(req.name), 'name');
  need(HEX32.test(req.keyX) && HEX32.test(req.keyY), 'key');
  need(Number.isInteger(req.years) && req.years >= 1 && req.years <= 10, 'years');
  return { name: req.name, keyX: req.keyX, keyY: req.keyY, holder: req.holder, years_: BigInt(req.years) };
}

/** The claim's escrow: the registrar's CREATE2 SwapEscrow over the claim's key, holding the note's coin. */
function nameEscrow(registrar, asset, claim, nullifier, amount, refundCommitment, refundAmount) {
  const key = {
    nullifier,
    amount,
    nameHash: keccak256(stringToBytes(claim.name)),
    keyX: claim.keyX,
    keyY: claim.keyY,
    holder: claim.holder,
    years_: claim.years_,
    refundCommitment,
    refundAmount,
  };
  const salt = keccak256(encodeAbiParameters([{ type: 'tuple', components: NAME_KEY }], [key]));
  const bytecode = concatHex([SWAP_ESCROW_INIT_CODE, encodeAbiParameters([{ type: 'address' }], [asset])]);
  return { key, escrow: getContractAddress({ opcode: 'CREATE2', from: registrar, salt, bytecode }) };
}

const nameRelayBody = (req, spend, claim, refund) => ({
  action: 'nameClaim',
  chainId: req.chainId,
  registrar: req.registrar,
  spend: { proof: spend.proof, root: spend.root, nullifier: spend.nullifier, amount: String(spend.amount) },
  claim: { name: claim.name, keyX: claim.keyX, keyY: claim.keyY, holder: claim.holder, years: String(claim.years_) },
  refund: { proof: refund.proof, commitment: refund.commitment, amount: String(refund.amount) },
});

/**
 * A private name claim from one whole GLOAM note (web runPrivateNameClaim steps 2
 * to 4): the refund note (the note less 1%), the claim's escrow checked against the
 * registrar's own escrowFor, the note's unshield proved to that escrow, and the
 * refund note's shield proof. Nothing is sent.
 */
async function proveNameClaim(req) {
  const note = await spendNote(req);
  const claim = nameClaimOf(req);
  need(req.files && req.files.shield && req.files.unshield, 'circuit files');
  const client = clientOf(req.chainId, req.rpc);
  const amount = BigInt(note.amountWei);
  const back = await makeBoundNotePoseidon(refundAmountFor(amount), note.asset);
  const backAmount = refundAmountFor(amount);
  const nullifier = fieldToHex(await noteNullifierPoseidon(hexToField(note.secret), hexToField(note.commitment)));
  const { key, escrow } = nameEscrow(req.registrar, note.asset, claim, nullifier, amount, back.commitment, backAmount);
  const says = await client.readContract({ address: req.registrar, abi: REGISTRAR_ABI, functionName: 'escrowFor', args: [key] });
  if (says.toLowerCase() !== escrow.toLowerCase()) throw new Error("This claim's address didn't check out, so nothing was proved. Try again.");
  const path = await pathFor(req, note.commitment);
  const timing = { loadMs: 0, proveMs: 0 };
  const intent = await buildUnshieldIntent({
    secretHex: note.secret,
    amountWei: amount,
    asset: note.asset,
    to: escrow,
    path,
    prove: proverFor(req.files.unshield, timing),
    poolAddress: req.pool,
    chainId: req.chainId,
  });
  const [proof, root, spentNullifier] = intent.exec.args;
  need(spentNullifier.toLowerCase() === nullifier.toLowerCase(), 'note (its nullifier)');
  const shield = await proverFor(req.files.shield, timing)({
    commitment: hexToField(back.commitment).toString(),
    amount: backAmount.toString(),
    asset: toField(BigInt(note.asset)).toString(),
    secret: hexToField(back.secret).toString(),
  });
  const spend = { proof, root, nullifier, amount };
  const refund = { proof: shield.proofBytes, commitment: back.commitment, amount: backAmount };
  return {
    relay: nameRelayBody(req, spend, claim, refund),
    wallet: { to: req.registrar, data: encodeFunctionData({ abi: REGISTRAR_ABI, functionName: 'claim', args: [spend, claim, refund] }) },
    refund: exportOf({ ...back, amountWei: backAmount, asset: note.asset }),
    nullifier,
    escrow,
    loadMs: timing.loadMs,
    proveMs: timing.proveMs,
  };
}

/**
 * A name claim's money waiting at its escrow, put back as its refund note (web
 * finishNameClaimRefund): the same claim sent again takes the registrar's refunding
 * branch. Only the refund note's shield proof is made, again, from its secret.
 */
async function proveNameRefund(req) {
  const claim = nameClaimOf(req);
  need(HEX32.test(req.nullifier), 'nullifier');
  need(UINT.test(req.amountWei), 'amount');
  const r = req.refund;
  need(r && HEX32.test(r.secret) && HEX32.test(r.commitment) && UINT.test(r.amountWei) && ADDR.test(r.asset), 'refund note');
  need(req.files && req.files.wasm, 'circuit files');
  const c = await noteCommitmentPoseidon(hexToField(r.secret), BigInt(r.amountWei), r.asset);
  need(fieldToHex(c).toLowerCase() === r.commitment.toLowerCase(), 'refund note (it does not open its commitment)');
  const timing = { loadMs: 0, proveMs: 0 };
  const shield = await proverFor(req.files, timing)({
    commitment: c.toString(),
    amount: r.amountWei,
    asset: toField(BigInt(r.asset)).toString(),
    secret: hexToField(r.secret).toString(),
  });
  const spend = { proof: UNUSED_PROOF, root: UNUSED_ROOT, nullifier: req.nullifier, amount: BigInt(req.amountWei) };
  const refund = { proof: shield.proofBytes, commitment: r.commitment, amount: BigInt(r.amountWei) };
  const { escrow } = nameEscrow(req.registrar, r.asset, claim, req.nullifier, BigInt(req.amountWei), r.commitment, BigInt(r.amountWei));
  return {
    relay: nameRelayBody(req, spend, claim, refund),
    wallet: { to: req.registrar, data: encodeFunctionData({ abi: REGISTRAR_ABI, functionName: 'claim', args: [spend, claim, refund] }) },
    escrow,
    loadMs: timing.loadMs,
    proveMs: timing.proveMs,
  };
}

const OPS = {
  ping: async () => ({ pong: true, sdk: SDK_VERSION }),
  makeNote,
  openNote,
  proveShield,
  proveSend,
  proveCashOut,
  readClaim,
  provePayment,
  proveFunds,
  swapAssets: async (req) => swapAssets(req),
  swapQuote,
  proveSwap,
  proveSwapRefund,
  swapOutcome,
  proveNameClaim,
  proveNameRefund,
  requestLink: async (req) => requestLink(req),
  readRequest: async (req) => readRequest(req),
  cashOutCheck: async (req) => ({ problem: cashOutProblem(req) }),
  /** Whether a commitment is a leaf yet (a payment or split that just landed), read from the tree. */
  leafOf: async (req) => {
    need(HEX32.test(req.commitment), 'commitment');
    const path = await treeOf(req).pathForCommitment(req.commitment);
    return { found: Boolean(path) };
  },
};

window.gloamEngine = {
  version: SDK_VERSION,
  handle(req) {
    const op = req && OPS[req.op];
    if (!op) return Promise.reject(new Error(`Unknown request ${req && req.op}`));
    return op(req);
  },
};
