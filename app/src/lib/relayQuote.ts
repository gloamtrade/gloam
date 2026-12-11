/**
 * Relay's quote API, POST /quote/v3, as every Gloam route asks it and reads it
 * (bridge/quote, bridge/private, bridge/solana, cashout/cross-chain and the
 * Starknet bring-in, lib/starknetPrivacy/cctpRelayServer).
 *
 * Relay retires POST /quote on 23 February 2027, throttles it without a key
 * from 11 December 2026 and cuts its limits in stages from 9 January 2027.
 * v3 needs RELAY_API_KEY on every call (x-api-key, server side only): without
 * one Relay answers 401 UNAUTHORIZED_QUOTE, so a route with no key refuses
 * before it asks.
 *
 * What v3 changed for the checks Gloam makes (Relay's migration guide,
 * docs.relay.link/references/api/api_guides/migrating-to-quote-v3):
 *  - the request id is top-level only; steps no longer carry it;
 *  - steps are flat: each v2 item is its own step, in the same order, with
 *    `status`, `data` and `check` on the step and no `items`. Gloam only ever
 *    took one-item steps, so the step count stays what it was;
 *  - a deposit address is an object, { address, type, depositor,
 *    depositTxHash, recoveryAddress }, not a string;
 *  - `fees` is what v2 called details.expandedPriceImpact: execution, swap,
 *    platform (v2's "relay"), app and sponsored, each { usd, amount,
 *    amountFormatted }, a cost as a negative usd and `sponsored` positive. v2's
 *    fees.relayer, relayerGas, relayerService and subsidized are gone, and the
 *    paying chain's gas moved from fees.gas to `originGas`;
 *  - amountUsd can be null where Relay has no price (read as unknown);
 *  - every error has an errorCode as well as a message.
 * Unchanged: details.currencyIn and currencyOut (amount, amountFormatted,
 * minimumAmount, currency), details.timeEstimate, and protocol.v2 (orderData
 * with its inputs, refunds, output payments, calls and deadline).
 *
 * Nothing here reads the key: a route passes it in. The readers are plain
 * functions, safe in the browser too (lib/bridge walletBridgeTxs uses them).
 */

export const RELAY_QUOTE_URL = "https://api.relay.link/quote/v3";

/** A request id as Relay makes them. */
export const RELAY_REQUEST_ID = /^0x[0-9a-fA-F]{64}$/;
/** A deposit address on any chain Relay takes one from: EVM, Solana, Tron or Bitcoin. */
export const RELAY_DEPOSIT_ADDRESS = /^[A-Za-z0-9]{25,64}$/;

type Json = Record<string, unknown>;
const obj = (x: unknown): Json | null => (x && typeof x === "object" && !Array.isArray(x) ? (x as Json) : null);

/** Relay's answer: whether it said yes, its HTTP status, and its JSON (null when that isn't an object). */
export type RelayQuoteAnswer = {
  ok: boolean;
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Relay's quote JSON is read field by field by each caller
  data: Record<string, any> | null;
};

/**
 * Ask Relay for a quote. Throws only when Relay can't be reached (or the time
 * runs out); every answer, a refusal included, comes back as it is.
 */
export async function fetchRelayQuote(
  body: Record<string, unknown>,
  apiKey: string,
  opts: { timeoutMs?: number; fetcher?: typeof fetch } = {},
): Promise<RelayQuoteAnswer> {
  const res = await (opts.fetcher ?? fetch)(RELAY_QUOTE_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    cache: "no-store",
  });
  const data = obj(await res.json().catch(() => null));
  return { ok: res.ok, status: res.status, data };
}

/**
 * The quote's request id, or null unless it is one. v3 has it at the top only;
 * a step that still names one must name the same.
 */
export function relayRequestId(data: unknown): string | null {
  const d = obj(data);
  const id = typeof d?.requestId === "string" ? d.requestId : "";
  if (!RELAY_REQUEST_ID.test(id)) return null;
  const steps = Array.isArray(d?.steps) ? (d.steps as unknown[]) : [];
  if (steps.some((s) => obj(s)?.requestId !== undefined && obj(s)?.requestId !== id)) return null;
  return id;
}

/**
 * The transaction a step asks for: v3's `data` on the step itself. Null for
 * anything but a "transaction" step with an object there (a v2 step, whose
 * transaction sat in `items`, reads as null too).
 */
export function relayStepTx(step: unknown): Json | null {
  const s = obj(step);
  if (s?.kind !== "transaction") return null;
  return obj(s.data);
}

/** A deposit step's one-time address (v3's depositAddress.address), or "" when there is none. */
export function relayDepositAddress(step: unknown): string {
  const a = obj(obj(step)?.depositAddress)?.address;
  return typeof a === "string" ? a : "";
}

/** One part of v3's `fees` in dollars, as Relay signs it (a cost is negative). Unknown or missing reads as 0. */
const feeUsd = (part: unknown): number => {
  const n = Number(obj(part)?.usd ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/**
 * What a quote costs in fees, in dollars, each never below 0:
 *  - relayUsd: Relay's side, execution, swap and platform, less what a sponsor covers;
 *  - appUsd: Gloam's own cut when BRIDGE_FEE_BPS is set (fees.app), or NaN when
 *    Relay leaves it out (lib/bridge quotedAppFee then works it out);
 *  - gasUsd: the paying chain's network fee (originGas), or null when Relay
 *    leaves it out or can't price it.
 */
export function relayFees(data: unknown): { relayUsd: number; appUsd: number; gasUsd: number | null } {
  const d = obj(data);
  const f = obj(d?.fees);
  const relayUsd = Math.max(-(feeUsd(f?.execution) + feeUsd(f?.swap) + feeUsd(f?.platform)) - feeUsd(f?.sponsored), 0);
  const app = obj(f?.app)?.usd;
  // Math.max keeps a NaN: an app fee Relay leaves out, or can't price, stays unknown.
  const appUsd = app === undefined || app === null ? NaN : Math.max(-Number(app), 0);
  const gas = obj(d?.originGas)?.amountUsd;
  const gasUsd = gas === undefined || gas === null ? NaN : Number(gas);
  return { relayUsd, appUsd, gasUsd: Number.isFinite(gasUsd) ? gasUsd : null };
}

/** Relay's errorCode and message, cut short, for the logs and the words shown. Never an address or the key. */
export function relayError(data: unknown): { code: string; message: string } {
  const d = obj(data);
  return {
    code: typeof d?.errorCode === "string" ? d.errorCode.slice(0, 64) : "",
    message: typeof d?.message === "string" ? d.message.slice(0, 300) : "",
  };
}

/** Codes that say nothing about the amount: the key, a limit, or Relay itself. */
const NOT_THE_AMOUNT = new Set(["UNAUTHORIZED_QUOTE", "FORBIDDEN", "RATE_LIMITED", "SERVICE_UNAVAILABLE", "UNKNOWN_ERROR"]);

/**
 * Relay refused because of the amount: under its minimum, or more than the
 * payer holds. Read from its words as before, but never when its code says the
 * key, a rate limit or Relay itself was the reason.
 */
export function relayAmountRefusal(data: unknown): boolean {
  const { code, message } = relayError(data);
  if (code === "AMOUNT_TOO_LOW" || code === "INSUFFICIENT_FUNDS") return true;
  if (NOT_THE_AMOUNT.has(code)) return false;
  return /amount|too (low|small)|insufficient/i.test(message);
}
