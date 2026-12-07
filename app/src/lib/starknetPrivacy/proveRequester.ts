/**
 * Who asks Gloam's prover for a proof (/api/starknet/prove), read from the
 * request itself, with no node read.
 *
 * The Starknet privacy SDK (ProofInvocationFactory) builds a proof invocation
 * as an INVOKE v3 from the pool whose calldata is one call to the pool's
 * compile_actions(user, viewing key, actions), and signs that transaction's
 * hash with the private account's own key. A Gloam private account's address
 * is its key's counterfactual address (account.ts accountAddress), so the
 * signature names the account that asked: its public key is recovered from
 * the signature and must give back the address in the calldata.
 *
 * That lets the prover budget (Starkscan's daily proofs) be counted per
 * private account, and refuse anything not signed by one: junk bodies used to
 * take a new Starkscan job each, two IPs could end proving for everyone until
 * midnight (30 November sweep). Proving needs no fee, so an account can still
 * spend its own share, but only its own.
 */
import { ec, hash, num } from "starknet";
import { accountAddress } from "./account";
import { sameStarknetAddress } from "./config";

const COMPILE_ACTIONS = BigInt(hash.getSelectorFromName("compile_actions"));
const FELT = /^0x[0-9a-fA-F]{1,64}$/;

export type ProveRequester = { ok: true; account: string } | { ok: false; reason: string };

type Bound = { max_amount?: unknown; max_price_per_unit?: unknown };
type Invoke = {
  type?: unknown;
  version?: unknown;
  sender_address?: unknown;
  calldata?: unknown;
  signature?: unknown;
  nonce?: unknown;
  resource_bounds?: { l1_gas?: Bound; l2_gas?: Bound; l1_data_gas?: Bound };
  tip?: unknown;
  paymaster_data?: unknown;
  account_deployment_data?: unknown;
  nonce_data_availability_mode?: unknown;
  fee_data_availability_mode?: unknown;
};

const felts = (x: unknown, most: number): bigint[] | null => {
  if (!Array.isArray(x) || x.length > most) return null;
  const out: bigint[] = [];
  for (const v of x) {
    if (typeof v !== "string" || !FELT.test(v)) return null;
    out.push(BigInt(v));
  }
  return out;
};
const felt = (x: unknown): bigint | null => (typeof x === "string" && FELT.test(x) ? BigInt(x) : null);
const bound = (b: Bound | undefined) => {
  const a = felt(b?.max_amount);
  const p = felt(b?.max_price_per_unit);
  return a === null || p === null ? null : { max_amount: a, max_price_per_unit: p };
};
const dam = (x: unknown): 0 | 1 | null => (x === "L1" ? 0 : x === "L2" ? 1 : null);

/**
 * The private account that signed `tx`, a proof invocation for `pool` on the chain
 * `chainId`, with Gloam's account class; or why it isn't one.
 */
export function proveRequester(tx: unknown, ctx: { pool: string; chainId: string; accountClassHash: string; maxCalldata?: number }): ProveRequester {
  const t = tx as Invoke | null;
  if (!t || typeof t !== "object") return { ok: false, reason: "not_an_invoke" };
  if (t.type !== "INVOKE" || typeof t.version !== "string" || BigInt(FELT.test(t.version) ? t.version : "0x0") !== 3n) return { ok: false, reason: "not_an_invoke_v3" };
  if (typeof t.sender_address !== "string" || !sameStarknetAddress(t.sender_address, ctx.pool)) return { ok: false, reason: "not_the_pool" };
  const calldata = felts(t.calldata, ctx.maxCalldata ?? 20_000);
  // [1 call, the pool, compile_actions, inner length, user, viewing key, ...actions]
  if (!calldata || calldata.length < 6 || calldata[0] !== 1n || !sameStarknetAddress(num.toHex(calldata[1]!), ctx.pool) || calldata[2] !== COMPILE_ACTIONS) {
    return { ok: false, reason: "not_compile_actions" };
  }
  if (calldata[3] !== BigInt(calldata.length - 4)) return { ok: false, reason: "calldata_length" };
  const user = num.toHex(calldata[4]!);
  const sig = felts(t.signature, 2);
  if (!sig || sig.length !== 2) return { ok: false, reason: "signature" };
  const nonce = felt(t.nonce);
  const tip = felt(t.tip);
  const paymasterData = felts(t.paymaster_data, 16);
  const accountDeploymentData = felts(t.account_deployment_data, 16);
  const nDam = dam(t.nonce_data_availability_mode);
  const fDam = dam(t.fee_data_availability_mode);
  const l1 = bound(t.resource_bounds?.l1_gas);
  const l2 = bound(t.resource_bounds?.l2_gas);
  const l1d = bound(t.resource_bounds?.l1_data_gas);
  if (nonce === null || tip === null || !paymasterData || !accountDeploymentData || nDam === null || fDam === null || !l1 || !l2 || !l1d) {
    return { ok: false, reason: "invoke_fields" };
  }
  let msgHash: string;
  try {
    msgHash = hash.calculateInvokeTransactionHash({
      senderAddress: num.toHex(calldata[1]!),
      version: "0x3",
      compiledCalldata: calldata.map((v) => num.toHex(v)),
      chainId: ctx.chainId,
      nonce,
      accountDeploymentData: accountDeploymentData.map((v) => num.toHex(v)),
      nonceDataAvailabilityMode: nDam,
      feeDataAvailabilityMode: fDam,
      resourceBounds: { l1_gas: l1, l2_gas: l2, l1_data_gas: l1d },
      tip,
      paymasterData: paymasterData.map((v) => num.toHex(v)),
    } as never);
  } catch {
    return { ok: false, reason: "invoke_fields" };
  }
  // The signer's public key, recovered from the signature (either recovery bit), must be the
  // key whose Gloam account is the user in the calldata.
  const [r, s] = sig as [bigint, bigint];
  for (const bit of [0, 1]) {
    try {
      const point = new ec.starkCurve.Signature(r, s).addRecoveryBit(bit).recoverPublicKey(msgHash.replace(/^0x/, "").padStart(64, "0"));
      const starkKey = num.toHex(point.x);
      if (!sameStarknetAddress(accountAddress(starkKey, ctx.accountClassHash), user)) continue;
      if (ec.starkCurve.verify(new ec.starkCurve.Signature(r, s), msgHash, point.toHex(false))) return { ok: true, account: user };
    } catch {
      // not this bit
    }
  }
  return { ok: false, reason: "not_signed_by_the_account" };
}
