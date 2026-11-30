/* eslint-disable @typescript-eslint/no-explicit-any -- Relay's quote JSON is read field by field and checked below */
import { NextResponse } from "next/server";
import { formatUnits, isAddress, parseUnits } from "viem";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { getNetwork, isNetworkKey } from "@/lib/networks";
import {
  BRIDGE_DESTINATIONS,
  BRIDGE_MAX_USD,
  BRIDGE_MIN_USD,
  RELAY_REFERRER,
  bridgeChain,
  bridgeFeeSetting,
  bridgeToken,
  quotedAppFee,
  relayAppFees,
  swapSource,
  validRefundAddress,
  walletBridgeTxs,
  type BridgeQuote,
} from "@/lib/bridge";
import { noteRelayQuote } from "@/lib/relayLedger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RELAY_API = "https://api.relay.link";
/** Quotes per IP per minute. Each one makes a fresh deposit address at Relay. */
const RATE_LIMIT = 12;
/**
 * Swap prices per IP per minute: no deposit address, and the panel re-prices as
 * the amount is typed. Its own bucket: the MCP's private swap quotes count apart.
 */
const SWAP_RATE_LIMIT = 60;

const ADDRESS_NAME: Record<string, string> = { svm: "Solana", tvm: "Tron", bvm: "Bitcoin" };

function fail(status: number, message: string, headers?: HeadersInit) {
  return NextResponse.json({ ok: false, error: { message } }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/**
 * A one-time Relay deposit address: { chainId, symbol, network, amount, recipient, refundTo? }.
 * The person sends `amount` of that token to the returned address and Relay
 * delivers the network's stablecoin to `recipient`. Gloam keeps nothing unless
 * BRIDGE_FEE_BPS is set; the quote says so either way (appFee).
 *
 * With `fromWallet: true` on an EVM chain, the connected wallet (`recipient`)
 * pays instead: no deposit address, and the quote carries the transactions it
 * signs (`evmTxs`: an approve and the deposit, or the deposit alone), checked by
 * walletBridgeTxs. The money lands in the same wallet on the destination chain,
 * and a refund goes back to it on the source chain.
 */
export async function POST(req: Request) {
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return fail(400, "Send the details as JSON.");
  }
  // `null`, a number or an array is valid JSON but not the details
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail(400, "Send the details as JSON.");
  const body = parsed as Record<string, unknown>;

  // A swap price only when the chain asked is this network's own swap source (as resolved
  // below); anything else is a deposit-address quote, under its own tighter bucket.
  const swapAsk = typeof body.network === "string" && isNetworkKey(body.network) && swapSource(getNetwork(body.network))?.id === Number(body.chainId);
  const rate = await hitRateLimit(
    clientIp(req),
    swapAsk ? "bridge-swap-quote" : "bridge-quote",
    swapAsk ? SWAP_RATE_LIMIT : RATE_LIMIT
  );
  if (!rate.allowed) return fail(429, "Too many tries. Wait a minute.", { "Retry-After": String(rate.retryAfterSec) });

  if (typeof body.network !== "string" || !isNetworkKey(body.network)) return fail(400, "Pick a Gloam network.");
  const network = getNetwork(body.network);
  const dest = BRIDGE_DESTINATIONS[network.family];
  if (!dest) return fail(400, `Bringing money over isn't on ${network.label} yet.`);
  const swap = swapSource(network);
  const chain = swap && Number(body.chainId) === swap.id ? swap : bridgeChain(Number(body.chainId));
  const token = chain && typeof body.symbol === "string" ? bridgeToken(chain, body.symbol) : null;
  if (!chain || !token) return fail(400, "Pick where the money is coming from.");
  if (!chain.swap && chain.id === dest.chainId) return fail(400, `The money is already on ${dest.chain}. Add it privately from your wallet.`);

  const recipient = typeof body.recipient === "string" ? body.recipient : "";
  if (!isAddress(recipient)) return fail(400, "Connect a wallet to receive the money.");

  const amountText = typeof body.amount === "string" ? body.amount.trim() : "";
  if (!/^\d+(\.\d+)?$/.test(amountText) || !(Number(amountText) > 0)) return fail(400, "Enter an amount.");
  if (token.stable && (Number(amountText) < BRIDGE_MIN_USD || Number(amountText) > BRIDGE_MAX_USD)) {
    return fail(400, `Enter an amount from ${BRIDGE_MIN_USD} to ${BRIDGE_MAX_USD.toLocaleString("en-US")}.`);
  }
  let amount: bigint;
  try {
    amount = parseUnits(amountText, token.decimals);
  } catch {
    return fail(400, "That amount has too many decimals.");
  }

  // Refunds go back to the sender's own address on the source chain. On an
  // EVM chain that is the same address as the connected wallet.
  const fromWallet = body.fromWallet === true && chain.kind === "evm" && !chain.swap;
  const refundTo = chain.kind === "evm" ? recipient : typeof body.refundTo === "string" ? body.refundTo.trim() : "";
  if (!validRefundAddress(chain.kind, refundTo)) {
    return fail(400, `Add your ${ADDRESS_NAME[chain.kind] ?? chain.name} address, so a failed transfer can be sent back to you.`);
  }

  const apiKey = process.env.RELAY_API_KEY;
  if (chain.needsKey && !apiKey) return fail(400, `${chain.name} transfers aren't switched on yet.`);
  const feeSetting = bridgeFeeSetting(process.env);

  let res: Response;
  try {
    res = await fetch(`${RELAY_API}/quote`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(apiKey ? { "x-api-key": apiKey } : {}) },
      body: JSON.stringify({
        // A swap, or a bridge paid from the wallet, is signed by the person's own
        // wallet, so Relay builds it for that wallet.
        user: chain.swap || fromWallet ? recipient : chain.kind === "evm" ? "0x000000000000000000000000000000000000dEaD" : refundTo,
        recipient,
        originChainId: chain.id,
        destinationChainId: dest.chainId,
        originCurrency: token.address,
        destinationCurrency: dest.token.address,
        amount: amount.toString(),
        tradeType: "EXACT_INPUT",
        useDepositAddress: !chain.swap && !fromWallet,
        refundTo,
        appFees: relayAppFees(feeSetting),
        // Relay refuses a referrer without a key; with one, it tags the request for /admin.
        ...(apiKey ? { referrer: RELAY_REFERRER } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
  } catch {
    return fail(502, "Couldn't reach the bridge. Try again.");
  }

  const data = (await res.json().catch(() => null)) as Record<string, any> | null;
  const step = data?.steps?.[0];
  const out = data?.details?.currencyOut;
  if (!res.ok || (!chain.swap && !fromWallet && !step?.depositAddress) || !step?.requestId || !out) {
    const msg = typeof data?.message === "string" ? data.message : "";
    return fail(502, /amount|too (low|small)|insufficient/i.test(msg) ? "That amount is too small to bridge. Try a little more." : "The bridge couldn't make a route right now. Try again.");
  }

  const usdIn = Number(data?.details?.currencyIn?.amountUsd ?? NaN);
  if (Number.isFinite(usdIn) && (usdIn < BRIDGE_MIN_USD || usdIn > BRIDGE_MAX_USD)) {
    return fail(400, `Bridge between $${BRIDGE_MIN_USD} and $${BRIDGE_MAX_USD.toLocaleString("en-US")} at a time. That's about $${usdIn.toFixed(2)}.`);
  }

  // The swap the wallet will sign: one plain transaction on this chain, sending
  // exactly the amount asked for. Anything else is refused rather than signed.
  let tx: BridgeQuote["tx"] = null;
  if (chain.swap) {
    const item = step.items?.[0]?.data;
    const ok =
      data?.steps?.length === 1 &&
      step.kind === "transaction" &&
      step.items?.length === 1 &&
      item &&
      Number(item.chainId) === chain.id &&
      typeof item.to === "string" &&
      isAddress(item.to) &&
      typeof item.data === "string" &&
      /^0x[0-9a-fA-F]*$/.test(item.data) &&
      BigInt(item.value ?? 0) === amount;
    if (!ok) return fail(502, "The swap couldn't make a route right now. Try again.");
    tx = { to: item.to, data: item.data, value: amount.toString(), chainId: chain.id };
  }

  // A bridge from the wallet: only the plain approve and deposit on this chain,
  // for exactly this amount, ever reach the wallet (lib/bridge walletBridgeTxs).
  let evmTxs: BridgeQuote["evmTxs"];
  if (fromWallet) {
    const txs = walletBridgeTxs(data, chain, token, amount, recipient);
    if (!txs || data?.steps?.some((s: any) => s?.requestId !== undefined && s.requestId !== step.requestId)) {
      return fail(502, "The bridge couldn't make a route right now. Try again.");
    }
    evmTxs = txs;
  }

  const feeUsd = ["relayer", "app"].reduce((sum, k) => sum + Number(data?.fees?.[k]?.amountUsd ?? 0), 0);
  const quote: BridgeQuote = {
    requestId: String(step.requestId),
    depositAddress: chain.swap || fromWallet ? "" : String(step.depositAddress),
    tx,
    ...(evmTxs ? { evmTxs } : {}),
    send: {
      amount: amountText,
      symbol: token.symbol,
      chain: chain.name,
      chainId: chain.id,
      logo: token.logo,
      usd: Number.isFinite(usdIn) ? Math.round(usdIn * 100) / 100 : null,
    },
    receive: {
      amount: String(out.amountFormatted ?? formatUnits(BigInt(out.amount ?? 0), dest.token.decimals)),
      minimum: formatUnits(BigInt(out.minimumAmount ?? out.amount ?? 0), dest.token.decimals),
      symbol: dest.token.symbol,
      chain: dest.chain,
      logo: dest.token.logo,
    },
    feeUsd: Math.round(feeUsd * 100) / 100,
    appFee: quotedAppFee(feeSetting, data?.fees?.app?.amountUsd, usdIn),
    timeSec: Number(data?.details?.timeEstimate ?? 0),
    bitcoin: chain.kind === "bvm",
  };
  // For /admin's count (lib/relayLedger), with no wallet. A swap is left out: the
  // panel re-prices it as the amount is typed, so most never run. A bridge from the
  // wallet goes on by its request id alone (no deposit address to note).
  if (apiKey && !chain.swap) await noteRelayQuote(quote.requestId, quote.depositAddress);
  return NextResponse.json({ ok: true, data: quote }, { headers: { "Cache-Control": "no-store" } });
}
