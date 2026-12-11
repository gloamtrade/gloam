/**
 * Bring money over into the private balance on the post-quantum vaults, checked
 * against each live vault without sending anything (app/api/bridge/private,
 * lib/bridge BRIDGE_DESTINATIONS).
 *
 * When money arrives, Relay's router runs [approve, shieldBound] on the vault.
 * On a post-quantum vault the shield proof is about 60 KB, so the call is about
 * 61 KB of calldata. For each mainnet that moved, this makes a real post-quantum
 * shield proof (the files the app serves, checked against their pins) for 2 of
 * the stablecoin that lands, asks the vault's own verifier, then eth_calls and
 * estimates the exact shieldBound the private route hands Relay, from Relay's
 * router. The router's token balance and its approval to the vault are written
 * in by state override, standing in for the delivery and the approve that come
 * first. No key is used and nothing is broadcast.
 *
 * RELAY_QUOTE=1 also asks Relay's quote API, POST /quote/v3 with RELAY_API_KEY
 * from the environment (read only: nothing is signed or sent), for an
 * EXACT_OUTPUT order from Arbitrum USDC carrying those two calls, and checks the
 * calls come back whole, with what Relay charges to run them (v3's
 * fees.execution: the destination gas and Relay's service).
 *
 * On 2026-12-11 all six passed (Base, Robinhood Chain, Tempo, BNB Chain, Elysium,
 * Ethereum): each vault's verifier took its proof (59.8 to 61.5 KB), shieldBound
 * from Relay's router used 5.67M to 5.78M gas (7.64M on Tempo), and Relay quoted
 * every one with both calls carried whole, pricing the destination gas at 0.02 to
 * 0.29 USD (1.48 to 2.91 USD on Ethereum). A quote took 2 to 27 s (5 to 10 s with
 * a Groth16-sized call), so the private route waits up to 50 s for one. (Those
 * quotes were asked of POST /quote, before the move to /quote/v3.)
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/sim-pq-private-landing.mts
 * ONLY=base-mainnet runs one network.
 */
import "./browser-shim.mts";
import { readFileSync } from "node:fs";
import {
  createPublicClient,
  decodeErrorResult,
  encodeAbiParameters,
  encodeFunctionData,
  http,
  keccak256,
  parseAbi,
  parseUnits,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { makeBoundNotePoseidon, pqProver } from "@gloamtrade/sdk";

process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
process.env.NEXT_PUBLIC_BNB_ENABLED = "1";
process.env.NEXT_PUBLIC_BNB_LIVE_SINCE ??= "19 November 2026";
const { getNetwork } = await import("../src/lib/networks");
const { BRIDGE_DESTINATIONS } = await import("../src/lib/bridge");
const { fetchPinned, pqFilesFor } = await import("../src/lib/pq/artifacts");
const { loadPqBackend } = await import("../src/lib/pq/backend");
const { fetchRelayQuote, relayError } = await import("../src/lib/relayQuote");

/** Relay's router on the destination: where an order's payment goes and what calls shieldBound (quotes of 2026-12-11). */
const ROUTER = "0x0729e2a4716d9f7dd17858d5d504426d228697f7" as Address;
const KEYS = ["base-mainnet", "robinhood-mainnet", "tempo-mainnet", "bnb-mainnet", "elysium-mainnet", "ethereum-mainnet"] as const;

const PUBLIC = new URL("../public/", import.meta.url);
const localFetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  try {
    return new Response(readFileSync(new URL(`.${url.pathname}`, PUBLIC)), { status: 200 });
  } catch {
    return new Response("missing", { status: 404 });
  }
}) as typeof fetch;
const files = pqFilesFor("shield", "http://gloam.local/circuits");
const [blob, wasm, proverWasm] = await Promise.all([
  fetchPinned(files.blob.url, files.blob.sha256, localFetch),
  fetchPinned(files.wasm.url, files.wasm.sha256, localFetch),
  fetchPinned(files.prover.url, files.prover.sha256, localFetch),
]);
const backend = await loadPqBackend(proverWasm);
const prove = pqProver({ backend, circuit: "shield", load: async () => ({ blob, wasm }) });

const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
const poolAbi = parseAbi([
  "function shieldVerifier() view returns (address)",
  "function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof)",
]);
const verifierAbi = parseAbi(["function verify(bytes proof, uint256[] publicInputs) view returns (bool)"]);
const errors = parseAbi([
  "error OverDepositLimit()",
  "error InvalidProof()",
  "error InvalidAmount()",
  "error DuplicateCommitment()",
  "error TransferFailed()",
  "error FeeOnTransferNotSupported()",
  "error Error(string)",
]);

const mapSlot = (key: Address, base: bigint) => keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [key, base]));
const allowSlot = (owner: Address, spender: Address, base: bigint) =>
  keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [spender, mapSlot(owner, base)]));

function why(e: unknown): string {
  let cur = e as { data?: unknown; cause?: unknown } | undefined;
  for (let i = 0; cur && i < 8; i++) {
    const d = cur.data as Hex | { data?: Hex } | undefined;
    const raw = typeof d === "string" ? d : d?.data;
    if (raw && raw.startsWith("0x") && raw.length >= 10) {
      try {
        return decodeErrorResult({ abi: errors, data: raw }).errorName;
      } catch {
        return `revert ${raw.slice(0, 10)}`;
      }
    }
    cur = cur.cause as typeof cur;
  }
  return ((e as { shortMessage?: string }).shortMessage ?? String(e)).split("\n")[0]!;
}

let failed = false;
for (const key of KEYS) {
  if (process.env.ONLY && process.env.ONLY !== key) continue;
  const net = getNetwork(key);
  const dest = BRIDGE_DESTINATIONS[net?.family];
  if (!net || !dest || !net.pool || net.proofSystem !== "pq") {
    console.log(`${key}: not on its post-quantum vault in this build, skipped`);
    continue;
  }
  const pool = net.pool as Address;
  const asset = dest.token.address as Address;
  const amount = parseUnits("2", dest.token.decimals);
  const client = createPublicClient({ transport: http(net.chain.rpcUrls.default.http[0], { timeout: 30_000, retryCount: 1 }) });

  /** The storage base of the token's balance or allowance mapping, found by reading it back under an override. */
  const findSlot = async (kind: "balance" | "allowance"): Promise<bigint | null> => {
    for (const base of [0n, 1n, 2n, 3n, 9n, 10n, 51n, 52n]) {
      const slot = kind === "balance" ? mapSlot(ROUTER, base) : allowSlot(ROUTER, pool, base);
      const read = await client
        .readContract({
          address: asset,
          abi: erc20,
          functionName: kind === "balance" ? "balanceOf" : "allowance",
          args: (kind === "balance" ? [ROUTER] : [ROUTER, pool]) as never,
          stateOverride: [{ address: asset, stateDiff: [{ slot, value: toHex(amount, { size: 32 }) }] }],
        })
        .catch(() => null);
      if (read === amount) return base;
    }
    return null;
  };

  const t0 = performance.now();
  const note = await makeBoundNotePoseidon(amount, asset);
  const { proofBytes } = await prove({
    commitment: BigInt(note.commitment).toString(),
    amount: amount.toString(),
    asset: BigInt(asset).toString(),
    secret: BigInt(note.secret).toString(),
  });
  const ms = Math.round(performance.now() - t0);
  const inputs = [BigInt(note.commitment), amount, BigInt(asset)];
  const localOk = await backend.verify("shield", proofBytes, inputs);
  let line = `${net.label}: ${(proofBytes.length - 2) / 2}-byte proof in ${ms} ms, wasm verifier ${localOk}`;
  let vaultOk = false;
  try {
    const verifier = (await client.readContract({ address: pool, abi: poolAbi, functionName: "shieldVerifier" })) as Address;
    vaultOk = await client.readContract({ address: verifier, abi: verifierAbi, functionName: "verify", args: [proofBytes, inputs] });
    line += `, vault's verifier ${vaultOk}`;
  } catch (e) {
    line += `, vault's verifier unreadable (${why(e)})`;
  }
  // The exact calls app/api/bridge/private asks Relay to run.
  const approveData = encodeFunctionData({ abi: erc20, functionName: "approve", args: [pool, amount] });
  const shieldData = encodeFunctionData({ abi: poolAbi, functionName: "shieldBound", args: [asset, amount, note.commitment as Hex, proofBytes] });
  line += `; shieldBound is ${(shieldData.length - 2) / 2} bytes`;
  const [balanceBase, allowanceBase] = await Promise.all([findSlot("balance"), findSlot("allowance")]);
  if (balanceBase === null || allowanceBase === null) {
    line += "; the token's storage could not be overridden here, so no eth_call";
  } else {
    const stateOverride = [
      {
        address: asset,
        stateDiff: [
          { slot: mapSlot(ROUTER, balanceBase), value: toHex(amount, { size: 32 }) },
          { slot: allowSlot(ROUTER, pool, allowanceBase), value: toHex(amount, { size: 32 }) },
        ],
      },
    ];
    try {
      await client.call({ account: ROUTER, to: pool, data: shieldData, stateOverride });
      const gas = await client.estimateGas({ account: ROUTER, to: pool, data: shieldData, stateOverride });
      line += `; from Relay's router: eth_call OK, gas ${gas}`;
    } catch (e) {
      line += `; from Relay's router it reverts: ${why(e)}`;
      failed = true;
    }
  }
  if (!localOk || !vaultOk) failed = true;
  console.log(line);

  if (process.env.RELAY_QUOTE === "1") {
    const user = "0x1111111111111111111111111111111111111111";
    const key = process.env.RELAY_API_KEY?.trim();
    if (!key) throw new Error("RELAY_QUOTE=1 needs RELAY_API_KEY: Relay's /quote/v3 takes no call without it");
    const q0 = Date.now();
    const res = await fetchRelayQuote(
      {
        user,
        recipient: user,
        refundTo: user,
        originChainId: 42161,
        destinationChainId: dest.chainId,
        originCurrency: "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
        destinationCurrency: asset,
        amount: amount.toString(),
        tradeType: "EXACT_OUTPUT",
        useDepositAddress: false,
        txs: [
          { to: asset, value: "0", data: approveData },
          { to: pool, value: "0", data: shieldData },
        ],
      },
      key,
      { timeoutMs: 60_000 },
    ).catch((e: unknown) => e as Error);
    if (res instanceof Error) {
      console.log(`   Relay: no answer (${res.message})`);
      failed = true;
      continue;
    }
    const data = res.data;
    const calls: string[] = (data?.protocol?.v2?.orderData?.output?.calls ?? []).map((c: unknown) => String(c).toLowerCase());
    const whole = calls.length === 2 && calls[0]!.includes(approveData.slice(2).toLowerCase()) && calls[1]!.includes(shieldData.slice(2).toLowerCase());
    console.log(
      `   Relay ${res.status} in ${((Date.now() - q0) / 1000).toFixed(1)} s: calls carried whole ${whole}, execution ${data?.fees?.execution?.usd ?? "?"} USD, pays in ${data?.details?.currencyIn?.amountFormatted ?? "?"} USDC for 2 out${res.ok ? "" : `, ${relayError(data).code} ${relayError(data).message}`}`
    );
    if (!res.ok || !whole) failed = true;
  }
}
process.exit(failed ? 1 : 0);
