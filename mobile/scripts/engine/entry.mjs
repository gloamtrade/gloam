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
  fieldToHex,
  hexToField,
  makeBoundNotePoseidon,
  noteCommitmentPoseidon,
  noteNullifierPoseidon,
  packGroth16Proof,
  toField,
} from '@gloamtrade/sdk';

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

const OPS = {
  ping: async () => ({ pong: true, sdk: SDK_VERSION }),
  makeNote,
  openNote,
  proveShield,
};

window.gloamEngine = {
  version: SDK_VERSION,
  handle(req) {
    const op = req && OPS[req.op];
    if (!op) return Promise.reject(new Error(`Unknown request ${req && req.op}`));
    return op(req);
  },
};
