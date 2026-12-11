/**
 * Rewrites a recorded Relay POST /quote answer into the POST /quote/v3 shape,
 * following Relay's migration guide
 * (docs.relay.link/references/api/api_guides/migrating-to-quote-v3), so the
 * self-tests read what lib/relayQuote reads. Used once on 11 December 2026 for
 * the fixtures recorded from /quote before the move:
 *   relay-xchain-strict-quote*.json (strict deposit addresses),
 *   relay-cctp-quote-{rh,tempo}.json (wallet-paid orders) and
 *   relay-pq-private-quote-base.json (a wallet-paid order, kept under `response`
 *   next to its `note`).
 * A capture made from /quote/v3 itself (with RELAY_API_KEY) needs none of this.
 *
 * What it changes, and nothing else:
 *  - steps: each item becomes its own step (id, action, description, kind,
 *    with the item's status, data and check), step ids "approval" read
 *    "approve", no step keeps a requestId, check endpoints point at
 *    /intents/status/v3, and a deposit address becomes
 *    { address, type, depositor, depositTxHash, recoveryAddress };
 *  - fees: v2's details.expandedPriceImpact becomes `fees` (relay is named
 *    platform), each part { usd, amount, amountFormatted } in fees.currency, the
 *    paying token, at the price details.currencyIn gives it; fees.gas becomes
 *    originGas; fees.relayer, relayerGas, relayerService and subsidized go;
 *  - details: expandedPriceImpact goes, EVM sender and recipient are lowercase;
 *  - the `deprecation` notice /quote added goes.
 * The order Relay signed (protocol.v2) and every amount in details stay as recorded.
 *
 * Run from app/:  node scripts/relay-quote-v3-fixture.mjs scripts/fixtures/<file>.json [strict|open]
 */
import { readFileSync, writeFileSync } from "node:fs";

const [file, depositType = "strict"] = process.argv.slice(2);
if (!file) throw new Error("usage: node scripts/relay-quote-v3-fixture.mjs <fixture.json> [strict|open]");
const text = readFileSync(file, "utf8");
const recorded = JSON.parse(text);
// A recording kept as { note, response } is rewritten inside `response`, and its note says so.
const wrapped = recorded && typeof recorded.note === "string" && recorded.response && typeof recorded.response === "object";
const v2 = wrapped ? recorded.response : recorded;
if (!Array.isArray(v2.steps) || !v2.steps.some((s) => Array.isArray(s.items))) throw new Error(`${file} is not a /quote (v2) answer`);

const lowerEvm = (a) => (typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : a);
const checkV3 = (check) =>
  check && typeof check.endpoint === "string"
    ? { ...check, endpoint: check.endpoint.replace(/^\/intents\/status(\/v2)?\?/, "/intents/status/v3?") }
    : check;

const steps = [];
for (const s of v2.steps) {
  for (const item of s.items) {
    const step = {
      id: s.id === "approval" ? "approve" : s.id,
      action: s.action,
      description: s.description,
      kind: s.kind,
      status: item.status,
      data: item.data,
    };
    if (item.check) step.check = checkV3(item.check);
    if (typeof s.depositAddress === "string" && s.depositAddress !== "") {
      step.depositAddress = { address: s.depositAddress, type: depositType, depositor: null, depositTxHash: null, recoveryAddress: null };
    }
    steps.push(step);
  }
}

// fees: v2's expandedPriceImpact, priced in the paying token
const cin = v2.details.currencyIn;
const decimals = cin.currency.decimals;
const price = Number(cin.amountUsd) / Number(cin.amountFormatted);
const format = (raw) => {
  const s = raw.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
};
const part = (usd) => {
  const u = String(usd ?? "0");
  if (Number(u) === 0) return { usd: "0", amount: "0", amountFormatted: "0" };
  const raw = BigInt(Math.round((Math.abs(Number(u)) / price) * 10 ** Math.min(decimals, 15))) * 10n ** BigInt(Math.max(decimals - 15, 0));
  return { usd: u, amount: raw.toString(), amountFormatted: format(raw) };
};
const epi = v2.details.expandedPriceImpact ?? {};
const fees = {
  execution: part(epi.execution?.usd),
  swap: part(epi.swap?.usd),
  platform: part(epi.relay?.usd),
  app: part(epi.app?.usd),
  sponsored: part(epi.sponsored?.usd),
  currency: cin.currency,
};

const details = { ...v2.details, sender: lowerEvm(v2.details.sender), recipient: lowerEvm(v2.details.recipient) };
delete details.expandedPriceImpact;

const gas = v2.fees?.gas;
const v3 = {
  requestId: v2.requestId,
  steps,
  fees,
  ...(gas && gas.amount !== "0" ? { originGas: { currency: gas.currency, amount: gas.amount, amountFormatted: gas.amountFormatted, amountUsd: gas.amountUsd, minimumAmount: gas.minimumAmount } } : {}),
  details,
  ...(v2.protocol ? { protocol: v2.protocol } : {}),
};
const out = wrapped
  ? { ...recorded, note: `${recorded.note} Rewritten into the POST /quote/v3 shape by scripts/relay-quote-v3-fixture.mjs.`, response: v3 }
  : v3;
// Written as the recording was: indented one space with a closing newline, or on one line.
writeFileSync(file, text.startsWith("{\n") ? JSON.stringify(out, null, 1) + "\n" : JSON.stringify(out));
console.log(`${file}: ${steps.length} step(s), fees ${Object.keys(fees).join(", ")}${v3.originGas ? ", originGas" : ""}`);
