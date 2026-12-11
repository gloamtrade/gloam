/**
 * Tools of the hosted MCP server (www.gloam.trade/mcp). Read and plan only:
 * nothing here signs, holds funds or takes a key. Names match the local
 * server (mcp/src/server.ts) where they overlap (gloam_info).
 *
 * Inputs are plain JSON Schema checked by hand, so the app needs no schema
 * library. Every call is screened for secrets first (./safety).
 */
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { DEPOSITS_PAUSED_MESSAGE, depositsPaused } from "@/lib/depositsPause";
import { faucetFor } from "@/lib/faucet";
import { EMBEDDED_WALLETS } from "@/lib/embeddedWallet";
import { MAINNET_ENABLED, getNetwork, NETWORK_KEYS, isNetworkKey, networkName, type GloamNetwork, type NetworkKey } from "@/lib/networks";
import { MAINNET_LAUNCH_ISO } from "@/lib/mainnet";
import { parseUnits, type Address } from "viem";
import { liveSwapMainnets, pqSwapsLiveAnywhere, swapPqLive, swapRouterFor, vaultSwapRouter } from "@/lib/vaultSwap";
import { BNB_ENABLED } from "@/lib/bnb";
import { SWAP_PUBLIC_LINE, SWAP_QUOTE_PER_MINUTE, SwapQuoteError, quoteSwapServer, type SwapQuote } from "@/lib/swapQuote";
import { knownTokens, shieldTokensFor } from "@/lib/tokens";
import { SDK_VERSION, STARKNET_FEES, STARKNET_PRIVACY, STARKNET_PRIVACY_NOTE, redactRpcUrl } from "@gloamtrade/sdk";
import { formatGwei, maxGasPriceWei } from "@/lib/relay/gasCeiling";
import { fetchOnchainMetrics } from "@/lib/onchainMetrics";
import {
  buildPaymentRequestLink,
  cleanRequestText,
  findRequestAsset,
  isValidRequestTag,
  normalizeRequestAmount,
  requestAssetsFor,
  REQUEST_NAME_MAX,
  REQUEST_NOTE_MAX,
} from "@/lib/paymentRequest";
import { LEGACY_DISCLOSURE } from "@/lib/disclosure";
import { MAX_PROOF_TEXT, ProofInputError, verifyProofText, type ApiVerifyResult } from "@/lib/proofsServer";
import { SharedCountUnavailable, hitRateLimit } from "./rateLimit";
import { findSecret, secretWarning } from "./safety";
import { HUNT_INPUT_MAX, countHuntStep, huntEnabled, huntMcpArg, huntMcpPiecesArg, huntSubject, mcpHuntFinal } from "@/lib/hunt";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { RINGS_PRIVACY_NOTE, SOLANA_NAME, SOLANA_RINGS_ENABLED, SOLANA_RINGS_NETWORK, ringsAssets } from "@/lib/solanaRings/config";
import { STARKNET_ENABLED, STARKNET_NETWORK, starknetConfig } from "@/lib/starknetPrivacy/config";

/** "Starknet" (or its testnet or devnet), as the app names it. */
const STARKNET_NAME = STARKNET_NETWORK === "mainnet" ? "Starknet" : STARKNET_NETWORK === "sepolia" ? "Starknet Sepolia" : "Starknet devnet";

export const SITE = "https://www.gloam.trade";
export const MCP_URL = `${SITE}/mcp`;
export const LOCAL_SERVER = "npx -y @gloamtrade/mcp";

/** Per IP, per minute, for the tools that do real work. */
const VERIFY_PER_MINUTE = 20;
const STATS_TIMEOUT_MS = 45_000;

export type ToolContext = {
  /** Origin for links this server makes: the site in production, the request's origin on localhost. */
  origin: string;
  ip: string;
};

type Args = Record<string, unknown>;

class ArgError extends Error {}

function ok(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function fail(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function optString(args: Args, key: string, max: number): string | undefined {
  const v = args[key];
  if (v == null || v === "") return undefined;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") throw new ArgError(`${key} must be text.`);
  if (v.length > max) throw new ArgError(`${key} is too long (at most ${max} characters).`);
  return v;
}

/** Base Sepolia is a choice once its pool is filled in, like a mainnet. */
const BASE_TESTNET = NETWORK_KEYS.includes("base");
/** So is Ethereum Sepolia. */
const ETHEREUM_TESTNET = NETWORK_KEYS.includes("ethereum");
/** Elysium testnet, once its switch is on and its pool is in (lib/elysium). */
const ELYSIUM_TESTNET_ON = NETWORK_KEYS.includes("elysium");

/** The network names a caller may pass: the testnets, then each mainnet once its pool is in. */
const NETWORK_CHOICES: NetworkKey[] = [
  "tempo",
  "robinhood",
  ...(BASE_TESTNET ? (["base"] as const) : []),
  ...(ETHEREUM_TESTNET ? (["ethereum"] as const) : []),
  ...NETWORK_KEYS.filter((k) => !getNetwork(k).testnet),
];

/** "a", "a and b", "a, b and c". */
function andList(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : items.join("");
}

function quotedChoices(): string {
  const q = NETWORK_CHOICES.map((k) => `"${k}"`);
  return q.length > 1 ? `${q.slice(0, -1).join(", ")} or ${q[q.length - 1]}` : q.join("");
}

function optNetwork(args: Args, fallback: NetworkKey | null = null): NetworkKey | null {
  const v = optString(args, "network", 32)?.trim().toLowerCase();
  if (v === undefined || v === "all") return fallback;
  if (!isNetworkKey(v)) throw new ArgError(`network must be ${quotedChoices()}.`);
  return v;
}

function optEnum<T extends string>(args: Args, key: string, values: readonly T[], fallback: T): T {
  const v = optString(args, key, 64)?.trim().toLowerCase();
  if (v === undefined) return fallback;
  if (!(values as readonly string[]).includes(v)) throw new ArgError(`${key} must be one of: ${values.join(", ")}.`);
  return v as T;
}

const TESTNET_PROP_TEXT = `Gloam network: ${andList([
  '"tempo" (Tempo Moderato testnet, private stablecoin payments)',
  '"robinhood" (Robinhood Chain testnet)',
  ...(BASE_TESTNET ? ['"base" (Base Sepolia testnet)'] : []),
  ...(ETHEREUM_TESTNET ? ['"ethereum" (Ethereum Sepolia testnet)'] : []),
  ...(ELYSIUM_TESTNET_ON ? ['"elysium" (Elysium testnet: test USDC; gas in HYPE)'] : []),
]).replace(/ and (?=[^,]*$)/, " or ")}.`;

const MAINNET_PROP_TEXT: Partial<Record<NetworkKey, string>> = {
  "tempo-mainnet": '"tempo-mainnet" (Tempo mainnet: USDC.e, pathUSD, USDT0, OUSD)',
  "robinhood-mainnet": '"robinhood-mainnet" (Robinhood Chain mainnet: USDG, GLOAM, PONS, CASHCAT, ETH, AI and ORBIO)',
  "base-mainnet": '"base-mainnet" (Base mainnet: USDC, EURC, USDT, ETH)',
  "ethereum-mainnet": '"ethereum-mainnet" (Ethereum mainnet: USDC, USDT, USDG, PYUSD, EURC, ETH)',
  "elysium-mainnet": '"elysium-mainnet" (Elysium mainnet: USDC, HYPE, KNTQ and CLOAK; gas in HYPE)',
  "bnb-mainnet": '"bnb-mainnet" (BNB Chain mainnet: USDT and USDC with 18 decimals, BNB, and BDX capped at 100,000 per deposit; gas in BNB)',
  "arc-mainnet": '"arc-mainnet" (Arc mainnet: USDC through its ERC-20 0x3600...0000, 6 decimals; gas in USDC)',
};

/** What each live mainnet takes as a deposit, for the networks tool. */
const MAINNET_DEPOSITS_TEXT = (
  [
    ["tempo-mainnet", "USDC.e, pathUSD, USDT0 and OUSD on Tempo"],
    ["robinhood-mainnet", "USDG, GLOAM, PONS, CASHCAT, ETH, AI and ORBIO on Robinhood Chain"],
    ["base-mainnet", "USDC, EURC, USDT and ETH on Base"],
    ["ethereum-mainnet", "USDC, USDT, USDG, PYUSD, EURC and ETH on Ethereum"],
    ["elysium-mainnet", "USDC on Elysium, with HYPE and KNTQ once their queued deposit limits land"],
    ["bnb-mainnet", "USDT, USDC (18 decimals each), BNB and BDX on BNB Chain"],
    ["arc-mainnet", "USDC on Arc (its ERC-20 0x3600...0000, 6 decimals)"],
  ] as const
)
  .filter(([k]) => (NETWORK_KEYS as readonly string[]).includes(k))
  .map(([, text]) => text)
  .join("; ");

/** The live mainnets as words: "Robinhood Chain, Tempo, Base and Ethereum". */
const MAINNET_NAMES_TEXT = andList(NETWORK_KEYS.filter((k) => !getNetwork(k).testnet).map((k) => getNetwork(k).label));

/** The testnets as a caller names them, for the mainnet-era description. */
const TESTNET_CHOICES_TEXT = andList([
  '"tempo" (Tempo Moderato)',
  '"robinhood" (Robinhood Chain testnet)',
  ...(BASE_TESTNET ? ['"base" (Base Sepolia)'] : []),
  ...(ETHEREUM_TESTNET ? ['"ethereum" (Ethereum Sepolia)'] : []),
  ...(ELYSIUM_TESTNET_ON ? ['"elysium" (Elysium testnet)'] : []),
]).replace(/ and (?=[^,]*$)/, " or ");

const NETWORK_PROP = {
  type: "string",
  enum: NETWORK_CHOICES,
  description: MAINNET_ENABLED
    ? `Gloam network: ${NETWORK_CHOICES.filter((k) => !getNetwork(k).testnet)
        .map((k) => MAINNET_PROP_TEXT[k])
        .join(", ")}, or a testnet: ${TESTNET_CHOICES_TEXT}.`
    : TESTNET_PROP_TEXT,
} as const;

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;

/** "Leave out for both" until a mainnet is listed next to the two testnets. */
const LEAVE_OUT = MAINNET_ENABLED ? "Leave out for every network." : "Leave out for both.";

/** Ethereum, when its pool is in: gas costs real ETH there, so the relay has a ceiling. */
const ETHEREUM_LINE = NETWORK_KEYS.includes("ethereum-mainnet")
  ? ` On Ethereum (1) the Gloam relay waits while gas is over its ceiling (${formatGwei(maxGasPriceWei(1) ?? 0n)} gwei); a cash out for later waits for gas to come down.`
  : "";

/** Base Sepolia, when it is in: a testnet on the mainnet vault and keys. */
const BASE_TESTNET_LINE =
  (BASE_TESTNET
    ? NETWORK_KEYS.includes("base") && getNetwork("base").proofSystem === "pq"
      ? " Base Sepolia (84532) is a testnet too, but runs the mainnet vault code with post-quantum proofs, deposit limits and the cash-out fee."
      : " Base Sepolia (84532) is a testnet too, but runs the mainnet vault with the final keys, deposit limits and the cash-out fee."
    : "") +
  (ETHEREUM_TESTNET
    ? " Ethereum Sepolia (11155111) is a testnet on the mainnet vault as well, with the final keys, deposit limits and the cash-out fee."
    : "");

/** The mainnets and the ones whose vault checks post-quantum proofs (lib/pqVaults). */
const MAINNET_NETS = NETWORK_KEYS.map((k) => getNetwork(k)).filter((n) => !n.testnet);
const PQ_MAINNETS = MAINNET_NETS.filter((n) => n.proofSystem === "pq");
const PROOFS_TEXT = !PQ_MAINNETS.length
  ? ", with the trusted setup's final keys (13 contributors) and deposit limits."
  : `, with deposit limits. ${
      PQ_MAINNETS.length === MAINNET_NETS.length ? "Every mainnet vault checks" : `The vaults on ${andList(PQ_MAINNETS.map((n) => n.label))} check`
    } post-quantum proofs (hash-based, no trusted setup). Notes made before the move stay in the old vaults, which check Groth16 proofs made with the trusted setup's final keys (13 contributors), until their owner moves them (in the app, or with gloam_move_to_new_vault in the local server).`;
const NOT_REVIEWED = PQ_MAINNETS.length
  ? "the swap routers, circuits, app and relay were not part of it. The post-quantum vaults run the same vault code, so none of its findings is fixed there (I-02 and I-04 no longer apply, because an owner guard holds each vault; each finding's status is on gloam.trade/security). Their verifiers, the move routers and GloamProofStage were not part of the review and have not had an outside review yet"
  : "the swap routers, circuits, app and relay were not part of it";
const LIVE_SWAPS = liveSwapMainnets();
const SWAPS_TEXT = LIVE_SWAPS
  ? ` Private swaps are live on ${LIVE_SWAPS} mainnet: who swapped stays private, the tokens and amounts are public.${
      pqSwapsLiveAnywhere()
        ? " They go through swap routers bound to the post-quantum vaults, sent in parts because the proof is about 150 KB; those routers have had internal review only."
        : ""
    } This server quotes them (gloam_swap_quote) and never makes one: swap in the app (Vault > Swap) or with the local server (${LOCAL_SERVER}${pqSwapsLiveAnywhere() ? `, 0.16.0 or later${BNB_ENABLED && swapPqLive(56) ? "; BNB Chain from the release after 0.16.0" : ""}` : ""}).`
  : " Private swaps are paused on the mainnets while balances move to the post-quantum vaults (the earlier swap routers are bound to the old vaults, and the new ones are deployed and not open for new swaps yet).";

/** Where Gloam runs, as one honest line. Testnets only until a mainnet pool is filled in. */
const STATUS = MAINNET_ENABLED
  ? `Mainnet: ${andList(
      NETWORK_KEYS.filter((k) => !getNetwork(k).testnet).map((k) => `${getNetwork(k).label} (${getNetwork(k).chainId})`)
    )}${PROOFS_TEXT} Direct deposits and private payments are free; a cash out costs ${CASH_OUT_FEE_PERCENT}. Reviewed internally before launch, and Kann Audits reviewed the vault contracts (report, 1 November 2026: gloam.trade/security) and found no Critical, High or Medium issues; ${NOT_REVIEWED}. Testnets: Tempo Moderato (42431) and Robinhood Chain testnet (46630), with development keys.${BASE_TESTNET_LINE}${ETHEREUM_LINE}${SWAPS_TEXT} The old private trade (sealed swaps) is retired.`
  : `Testnet only: Tempo Moderato (42431) and Robinhood Chain testnet (46630). Testnet proofs use development keys; the production ceremony is done (13 contributors) and mainnet deploys its final keys.${BASE_TESTNET_LINE} The old private trade (sealed swaps) is retired.`;

const WHAT_IS_PUBLIC =
  "Deposits and cash outs are public transactions (wallet, asset and amount show on chain). What stays private is everything in between: balances inside the vault, the amounts and parties of private sends, and the link between a deposit and a later cash out.";

const ANONYMITY =
  "Privacy is only as strong as the crowd of notes in the vault. The testnet vaults are young, so do not treat a cash out as unlinkable yet.";

const MAINNET_ANONYMITY =
  "Privacy is only as strong as the crowd of notes in the vault. The mainnet vaults are new, so do not treat a cash out as unlinkable yet.";

function appLinks(origin: string) {
  return {
    app: `${origin}/app`,
    deposit: `${origin}/app/vault?tab=shield`,
    swap: `${origin}/app/vault?tab=swap`,
    receive: `${origin}/app/vault?tab=move&mode=receive`,
    verify: `${origin}/verify`,
    transparency: `${origin}/transparency`,
    docs: `${origin}/docs`,
    agentDocs: `${origin}/docs/agents`,
  };
}

// ---------------------------------------------------------------- tool list

export const TOOLS: Tool[] = [
  {
    name: "gloam_info",
    title: "About Gloam",
    description:
      "What Gloam is, what this hosted server can do, and where to go to sign or spend. Call this first. This server only reads and plans: it never holds funds and never takes a private key, recovery phrase or note secret.",
    inputSchema: { type: "object", properties: {} },
    annotations: { title: "About Gloam", ...READ, openWorldHint: false },
  },
  {
    name: "gloam_networks",
    title: "Networks and assets",
    description:
      (MAINNET_ENABLED
      ? `The networks Gloam runs on, mainnets first, with each vault (pool) address, ${LIVE_SWAPS ? `the private swap routers (${LIVE_SWAPS} mainnet), ` : ""}the assets you can deposit (on mainnet: ${MAINNET_DEPOSITS_TEXT}; on testnet: OUSD and PathUSD on Tempo, USDG and ETH on Robinhood Chain, and more on Base Sepolia and Ethereum Sepolia${ELYSIUM_TESTNET_ON ? ", and test USDC on Elysium testnet" : ""}), explorers, RPCs and the testnet faucets.`
      : "The networks Gloam runs on, with each vault (pool) address, the assets you can deposit (OUSD and PathUSD on Tempo, USDG and ETH on Robinhood Chain), explorers, RPCs and faucets.") +
      (SOLANA_RINGS_ENABLED ? ` With no network given, also Gloam on ${SOLANA_NAME} (Helius Privacy Rings: in the app, the SDK and the local MCP server), listed apart.` : "") +
      (STARKNET_ENABLED ? ` With no network given, also Gloam on ${STARKNET_NAME} (Starknet's privacy pool: in the app, the SDK and the local MCP server), listed apart.` : ""),
    inputSchema: {
      type: "object",
      properties: { network: { ...NETWORK_PROP, description: `${NETWORK_PROP.description} ${LEAVE_OUT}` } },
    },
    annotations: { title: "Networks and assets", ...READ, openWorldHint: false },
  },
  {
    name: "gloam_vault_stats",
    title: "Vault stats",
    description:
      "Public totals for each Gloam vault, read from the chain: what it holds, and counts of deposits, private transfers, cash outs and payment messages. Totals only, no wallets. Cached about a minute.",
    inputSchema: {
      type: "object",
      properties: { network: { ...NETWORK_PROP, description: `${NETWORK_PROP.description} ${LEAVE_OUT}` } },
    },
    annotations: { title: "Vault stats", ...READ, openWorldHint: true },
  },
  {
    name: "gloam_create_payment_request",
    title: "Create a payment request link",
    description:
      "Make a link that asks someone to pay your Gloam address privately. It opens Pay in the Gloam app with the address, amount, asset and note filled in; the payer checks and sends. The details ride after the # of the link, so the payer's browser never sends them to a server. Needs your public Gloam address (gloamr2.… or gloamr1.…), never a key.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Your Gloam address to be paid at, gloamr2.… or gloamr1.… (public; find it in the app under Receive)." },
        network: { ...NETWORK_PROP, default: "robinhood" },
        asset: {
          type: "string",
          description: "Token symbol or address, e.g. USDG on Robinhood Chain, OUSD or PathUSD on Tempo. Default: the network's main stablecoin.",
        },
        amount: { type: "string", description: 'Amount in whole units, e.g. "12.50". Leave out to let the payer choose.' },
        note: { type: "string", description: `A reference the payer sees, e.g. "Invoice 042" (up to ${REQUEST_NOTE_MAX} characters).` },
        name: { type: "string", description: `Your name as the payer should see it (up to ${REQUEST_NAME_MAX} characters).` },
      },
      required: ["to"],
    },
    annotations: { title: "Create a payment request link", ...READ, openWorldHint: false },
  },
  {
    name: "gloam_verify_proof",
    title: "Verify a Gloam proof",
    description:
      "Check a Gloam proof someone shared with you: proof of funds (gloamfunds1:), proof of payment (gloampay1:), payroll total (gloamroll1:) or exact balance (gloambal1:). Runs the same checks as gloam.trade/verify on the server: the zero-knowledge proof, that it was made on Gloam's vault, who it is for, expiry, and the live vault state. The result names the network: `network.testnet` true means the proof was made with test funds, not on mainnet. A proof of payment shows a private payment was made, not who paid whom; a payroll total shows a run of payments the prover funded, not who was paid. Every proof is a snapshot, never a hold on the money: an exact balance or a payment shows the note was made, not that it is still unspent (`unspent` is null for them), and even a proof of funds, the only kind that checks unspent (`unspent` true), can be spent right after. Every result has `final: false` and a one-line `finality`: a payment or payroll payout is not settlement, since until the payee secures it in their own balance the sender can still move it back. Pass `expectVerifier` to fail a proof made for another reader. The older gloamdisc1 balance disclosure is never verified: anyone can copy one from a public deposit. Proofs are meant to be shared; they hold no secrets.",
    inputSchema: {
      type: "object",
      properties: {
        proof: { type: "string", description: "The full proof text, starting gloamfunds1:, gloampay1:, gloamroll1:, gloambal1: or gloamdisc1:." },
        expectVerifier: { type: "string", description: "Optional: the reader name the proof must be made for, e.g. \"Acme Bank\". A proof made for anyone else fails." },
      },
      required: ["proof"],
    },
    annotations: { title: "Verify a Gloam proof", ...READ, openWorldHint: true },
  },
  {
    name: "gloam_plan_deposit",
    title: "Plan a private deposit",
    description:
      "Plan a deposit into a private Gloam balance (a shield): the steps, what becomes public and what stays private, and the app link to do it. Does not sign or send anything; you sign in your own wallet in the app.",
    inputSchema: {
      type: "object",
      properties: {
        network: { ...NETWORK_PROP, default: "tempo" },
        asset: { type: "string", description: "Token symbol or address. Default: the network's main stablecoin (OUSD on Tempo, USDG on Robinhood Chain)." },
        amount: { type: "string", description: 'Amount in whole units, e.g. "25".' },
      },
    },
    annotations: { title: "Plan a private deposit", ...READ, openWorldHint: false },
  },
  {
    name: "gloam_mpp_how_to",
    title: "Private payments over MPP",
    description:
      "How to pay or charge privately over MPP (the Machine Payments Protocol, HTTP 402) with the gloam method from @gloamtrade/mppx-gloam, with code. A charge settles as a private transfer in a Gloam vault: the chain sees no amount, asset, payer or payee.",
    inputSchema: {
      type: "object",
      properties: {
        role: {
          type: "string",
          enum: ["pay", "charge", "both"],
          default: "both",
          description: '"charge" to get paid for an API or tool, "pay" for an agent or app paying one, "both" for both.',
        },
        network: { ...NETWORK_PROP, default: "tempo" },
      },
    },
    annotations: { title: "Private payments over MPP", ...READ, openWorldHint: false },
  },
  {
    name: "gloam_swap_quote",
    title: "Quote a private swap",
    description:
      "Quote a private swap from a private Gloam balance: what you would get, the route, the vault's fee, and the first thing that would stop the swap (too thin a pool, a refund the vault could not take back, the relay's floor where gas is dear), or none. Read only: it never builds or sends a swap. A private swap hides who swapped; the tokens and amounts are public. To swap, use the Gloam app or the local server (npx -y @gloamtrade/mcp, gloam_execute_private_swap).",
    inputSchema: {
      type: "object",
      properties: {
        network: { ...NETWORK_PROP, default: "robinhood-mainnet" },
        from: { type: "string", description: "The asset you pay with: a symbol (USDG, ETH, USDC.e) or a token address." },
        to: { type: "string", description: "The asset you receive: a symbol or a token address." },
        amount: { type: "string", description: 'How much of `from` to swap, in whole units, e.g. "100" or "0.05".' },
      },
      required: ["from", "to", "amount"],
    },
    annotations: { title: "Quote a private swap", ...READ, openWorldHint: true },
  },
  {
    name: "gloam_connect_full_agent",
    title: "Connect the full Gloam agent",
    description:
      "Commands to install the local Gloam MCP server, which can sign and pay (shield, private pay, x402 and MPP, spending limits) with keys kept on your machine: Claude Code, Codex, Cursor, VS Code, Claude Desktop and any MCP client, plus the plugin marketplace gloamtrade/gloam-plugins.",
    inputSchema: {
      type: "object",
      properties: {
        client: {
          type: "string",
          enum: ["claude-code", "codex", "cursor", "vscode", "claude-desktop", "gemini", "all"],
          default: "all",
          description: "Which app to show commands for.",
        },
      },
    },
    annotations: { title: "Connect the full Gloam agent", ...READ, openWorldHint: false },
  },
];

// ---------------------------------------------------------------- handlers

function info(ctx: ToolContext) {
  return {
    what: MAINNET_ENABLED
      ? `Gloam is the privacy layer for onchain finance: shielded balances, private payments and proofs you choose to share, for people and AI agents. Private stablecoin payments on ${MAINNET_NAMES_TEXT} mainnet, with testnets to practice on.`
      : "Gloam is the privacy layer for onchain finance: shielded balances, private payments and proofs you choose to share, for people and AI agents. Private stablecoin payments on Tempo, and private balances on Robinhood Chain.",
    wantItDoneForYou: {
      agent: `Add the local Gloam server (${LOCAL_SERVER}) to this AI client and give it a capped spending key. Then the agent can deposit, pay privately and check proofs end to end, inside limits you set. gloam_connect_full_agent has the one-line setup.`,
      oneLink: "Or ask for a link per action: a payment request link opens Pay in the app already filled in, so you only check it and sign.",
    },
    thisServer: {
      url: MCP_URL,
      does: "Reads and plans. No account, no install.",
      keys: "Never holds funds, never signs, and never takes a private key, recovery phrase or Gloam note secret. A tool call that looks like it holds one is refused.",
      toSignOrSpend: `Use the Gloam app (${ctx.origin}/app) in your own wallet, or the local MCP server (${LOCAL_SERVER}), which keeps keys on your machine.`,
    },
    tools: [
      "gloam_info: this overview",
      "gloam_networks: networks, vault addresses, assets, explorers and faucets",
      "gloam_vault_stats: public vault totals (holdings, deposits, private transfers, cash outs)",
      "gloam_create_payment_request: a link that asks someone to pay your Gloam address privately",
      "gloam_verify_proof: check a proof of funds, proof of payment, payroll total or exact balance",
      "gloam_plan_deposit: steps and app link for a private deposit",
      "gloam_mpp_how_to: pay or charge privately over MPP (HTTP 402), with code",
      "gloam_swap_quote: quote a private swap (price, route, and anything that would stop it); read only",
      "gloam_connect_full_agent: install the local server that can sign and pay, with spending limits",
    ],
    status: STATUS,
    whatIsPublic: WHAT_IS_PUBLIC,
    ...(SOLANA_RINGS_ENABLED ? { solana: solanaView(ctx.origin) } : {}),
    ...(STARKNET_ENABLED ? { starknet: starknetView(ctx.origin) } : {}),
    links: { ...appLinks(ctx.origin), github: "https://github.com/gloamtrade/gloam", email: "hello@gloam.trade" },
  };
}

function networkView(key: NetworkKey, origin: string) {
  const n = getNetwork(key);
  const faucet = faucetFor(key);
  const assets = requestAssetsFor(key);
  return {
    network: n.key,
    label: n.label,
    chainId: n.chainId,
    testnet: n.chain.testnet === true,
    status: n.status,
    note: n.note,
    // Shown redacted: an Elysium RPC from the env may carry an API key (lib/elysium).
    rpc: n.chain.rpcUrls.default.http[0] ? redactRpcUrl(n.chain.rpcUrls.default.http[0]) : null,
    // Where the RPC above keeps only recent blocks (Ethereum Sepolia): read logs and
    // state older than recentBlocks from historyRpc, and everything else from rpc.
    ...(n.historyRpc
      ? { historyRpc: { url: n.historyRpc.url, recentBlocks: Number(n.historyRpc.recentBlocks), use: "Logs, receipts and state older than recentBlocks below the head (the vault tree from deployBlock). It keeps everything but can trail the head by a minute or two, so wait for receipts on rpc." } }
      : {}),
    explorer: n.chain.blockExplorers?.default.url ?? null,
    pool: n.pool,
    poolExplorer: n.pool ? n.explorerAddress(n.pool) : null,
    deployBlock: n.deployBlock?.toString() ?? null,
    // groth16, or pq: a post-quantum vault (hash-based proofs, lib/pqVaults)
    proofSystem: n.proofSystem,
    // A network that moved to its post-quantum vault: the vault before it, where notes wait
    // to move (or cash out) with Groth16 proofs, and the router that moves them across.
    ...(n.legacyVault
      ? {
          oldVault: { pool: n.legacyVault.pool, deployBlock: n.legacyVault.deployBlock.toString(), proofSystem: n.legacyVault.proofSystem },
          moveRouter: n.moveRouter,
        }
      : {}),
    paymentMessageBoard: n.payMemo?.address ?? null,
    // BNB Chain only: its public RPCs keep about a day of logs (lib/bnb)
    ...(n.logCanary
      ? {
          logs: "This chain's public RPCs keep about a day of logs and answer an empty list for older blocks. Read the vault tree from deployBlock through an RPC that keeps every log; the SDK's gloamReadTransport(network) refuses an empty answer the chain does not back, so a missing history fails loudly.",
        }
      : {}),
    swapRouter: vaultSwapRouter(n.chainId),
    gas:
      n.family === "tempo"
        ? "Paid in stablecoins; Tempo has no gas coin. Deposits are tokens only."
        : n.family === "elysium"
          ? "HYPE (Elysium's gas coin). Deposits: USDC, and HYPE and KNTQ once their queued deposit limits land (depositLimit above 0)."
          : n.family === "bnb"
            ? "BNB (BNB Chain's gas coin), also a pool asset. Deposits: USDT and USDC (18 decimals each), BNB, and BDX (9 decimals, capped at 100,000 per deposit and 2,000,000 in total)."
            : n.family === "arc"
              ? "USDC (Arc's gas coin, 18 decimals natively). Deposits: USDC through its ERC-20 0x3600...0000 (6 decimals) only, never the native coin; it is the same money, so keep some back for gas."
              : "ETH",
    // The relay pays the gas of relayed payments; over this price it waits (Ethereum)
    relayMaxGasGwei: (() => {
      const c = maxGasPriceWei(n.chainId);
      return c === null ? null : formatGwei(c);
    })(),
    mainStablecoin: assets.find((a) => a.stable)?.symbol ?? null,
    assets: assets.map((a) => ({
      symbol: a.symbol,
      address: a.native ? null : a.address,
      decimals: a.decimals,
      // a dollar stablecoin; EURC is a euro one and is never counted as $1
      stablecoin: a.stable,
      ...(a.peg ? { peg: a.peg } : {}),
      native: a.native,
    })),
    // a mainnet has no faucet
    faucet: faucet
      ? {
          url: faucet.url.startsWith("/") ? `${origin}${faucet.url}` : faucet.url,
          gives: faucet.assets,
          how: faucet.blurb,
          ...(key === "robinhood" ? { usdg: "Test USDG: https://faucet.paxos.com/" } : {}),
        }
      : null,
  };
}

/**
 * Gloam on Solana, only while it is on (lib/solanaRings/config). Listed apart
 * from the networks: it has no Gloam vault, runs through Helius Privacy Rings,
 * hides less, and none of this server's other tools cover it.
 */
const LOCAL_SOLANA = "@gloamtrade/mcp 0.11.0 or later, the gloam_solana_* tools with GLOAM_AGENT_SOLANA_KEY";
const SDK_SOLANA = "@gloamtrade/sdk 0.9.0 or later, @gloamtrade/sdk/solana";

function solanaView(origin: string) {
  return {
    name: SOLANA_NAME,
    network: SOLANA_RINGS_NETWORK,
    how: "Helius Privacy Rings (the open Default Ring), with Gloam's account layer on top. There is no Gloam vault on Solana.",
    privacy: RINGS_PRIVACY_NOTE,
    assets: ringsAssets().map((a) => ({ symbol: a.symbol, mint: a.mint, decimals: a.decimals, ...(a.note ? { note: a.note } : {}) })),
    prover: "Proofs are made by Helius's prover, in an attested enclave.",
    fees: "Gloam's relay pays the Solana network fees, so a private account never needs SOL of its own.",
    app: `${origin}/app/solana`,
    agents: `The local MCP server (${LOCAL_SOLANA}) and the SDK (${SDK_SOLANA}) open the same private account as the app from the same wallet: balance, add, pay and cash out on ${SOLANA_NAME}, under spending limits. This server only lists it.`,
  };
}

/**
 * Gloam on Starknet, only while it is on (lib/starknetPrivacy/config). Listed
 * apart from the networks: it has no Gloam vault, runs on Starknet's own
 * privacy pool, and none of this server's other tools cover it.
 */
const LOCAL_STARKNET = "@gloamtrade/mcp 0.12.0 or later, the gloam_starknet_* tools with GLOAM_AGENT_PRIVATE_KEY";
const SDK_STARKNET = "@gloamtrade/sdk 0.10.0 or later, @gloamtrade/sdk/starknet";

function starknetView(origin: string) {
  const cfg = starknetConfig();
  return {
    name: STARKNET_NAME,
    network: STARKNET_NETWORK,
    how: "Starknet's own privacy pool (STRK20), with Gloam's account layer and relay on top. There is no Gloam vault on Starknet.",
    pool: cfg.pool,
    privacy: STARKNET_PRIVACY_NOTE,
    auditor: STARKNET_PRIVACY.auditor,
    prover: STARKNET_PRIVACY.prover,
    assets: cfg.tokens.map((t) => ({ symbol: t.symbol, address: t.address, decimals: t.decimals })),
    fees: STARKNET_FEES,
    app: `${origin}/app/vault (pick ${STARKNET_NAME} in the network menu)`,
    docs: `${origin}/docs/starknet`,
    agents: `The local MCP server (${LOCAL_STARKNET}) and the SDK (${SDK_STARKNET}) open the same private account as the app from the same wallet: balance, add, pay and cash out on ${STARKNET_NAME}, under spending limits. This server only lists it.`,
  };
}

function networks(args: Args, ctx: ToolContext) {
  const only = optNetwork(args);
  const keys = only ? [only] : NETWORK_KEYS;
  return {
    networks: keys.map((k) => networkView(k, ctx.origin)),
    ...(SOLANA_RINGS_ENABLED && !only ? { solana: solanaView(ctx.origin) } : {}),
    ...(STARKNET_ENABLED && !only ? { starknet: starknetView(ctx.origin) } : {}),
    status: STATUS,
  };
}

async function vaultStats(args: Args, ctx: ToolContext): Promise<CallToolResult> {
  const only = optNetwork(args);
  let m: Awaited<ReturnType<typeof fetchOnchainMetrics>>;
  try {
    m = await Promise.race([
      fetchOnchainMetrics(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), STATS_TIMEOUT_MS)),
    ]);
  } catch {
    return fail(`Could not read the vaults right now. Try again in a minute, or see ${ctx.origin}/transparency.`);
  }
  const nets = m.networks.filter((n) => !only || n.key === only);
  return ok({
    asOf: m.asOf,
    ageSec: m.ageSec,
    networks: nets.map((n) => ({
      network: n.key,
      label: n.label,
      testnet: n.testnet ?? getNetwork(n.key).testnet,
      chainId: n.chainId,
      pool: n.pool,
      // a network that moved to its post-quantum vault: the vault before it, counted together with pool
      ...(n.legacyPool ? { oldPool: n.legacyPool } : {}),
      vaultSince: n.vaultSince ? new Date(n.vaultSince * 1000).toISOString() : null,
      // Mainnet counts start at the public launch; balances are always live.
      countedSince: (n.testnet ?? getNetwork(n.key).testnet)
        ? n.vaultSince
          ? new Date(n.vaultSince * 1000).toISOString()
          : null
        : MAINNET_LAUNCH_ISO,
      heldUsd: Math.round(n.heldUsd * 100) / 100,
      unpriced: n.unpriced,
      holdings: n.assets.map((a) => ({ symbol: a.symbol, stablecoin: a.stable, held: a.held, heldUsd: a.heldUsd })),
      deposits: n.deposits,
      privateTransfers: n.transfers,
      cashouts: n.cashouts,
      paymentMessages: n.memos,
      firstActivity: n.firstActivity ? new Date(n.firstActivity * 1000).toISOString() : null,
      lastActivity: n.lastActivity ? new Date(n.lastActivity * 1000).toISOString() : null,
      stillCatchingUp: n.catchingUp,
      readError: n.error ? "The last read of this network failed; these figures are from the read before it." : null,
    })),
    ...(only
      ? {}
      : {
          // Mainnet first. The all-networks total adds the testnets and says so in its name.
          ...(m.mainnet
            ? {
                mainnet: {
                  heldUsd: Math.round(m.mainnet.heldUsd * 100) / 100,
                  // held there but not in heldUsd (no dollar price, EURC among them)
                  unpriced: m.mainnet.unpriced,
                  deposits: m.mainnet.deposits,
                  privateTransfers: m.mainnet.transfers,
                  cashouts: m.mainnet.cashouts,
                  paymentMessages: m.mainnet.memos,
                },
              }
            : {}),
          allNetworksIncludingTestnets: {
            heldUsd: Math.round(m.combined.heldUsd * 100) / 100,
            unpriced: m.combined.unpriced,
            deposits: m.combined.deposits,
            privateTransfers: m.combined.transfers,
            cashouts: m.combined.cashouts,
            paymentMessages: m.combined.memos,
          },
        }),
    about:
      "Vault-level totals anyone can read from public nodes. `mainnet` is the mainnets; `allNetworksIncludingTestnets` adds the testnets and is not a measure of mainnet deposits, so quote `mainnet` for how much is in Gloam, and name its `unpriced` assets beside it (they are held but not in heldUsd). Deposits, private transfers and cash outs are counted since countedSince: on mainnet that is the public launch, 21 Oct 2026 13:00 UTC, so the team's own checks before launch are not counted, while holdings are the live balance. That is why a vault can hold money with no deposit counted. A network with an `oldPool` moved to a new post-quantum vault: its figures are both vaults together, and a note moved from the old vault to the new one is not counted as a deposit or a cash out. Amounts of private transfers and who holds what inside a vault are not public, and are not here.",
    transparency: `${ctx.origin}/transparency`,
  });
}

function paymentRequest(args: Args, ctx: ToolContext): CallToolResult {
  const to = optString(args, "to", 600)?.trim();
  if (!to || !isValidRequestTag(to)) {
    return fail(
      `to must be your full Gloam address, starting gloamr2. or gloamr1. It is public and safe to share. Find it in the app under Receive: ${ctx.origin}/app/vault?tab=move&mode=receive`
    );
  }
  const network = optNetwork(args, "robinhood")!;
  const label = getNetwork(network).label;
  const assetIn = optString(args, "asset", 64)?.trim();
  const asset = assetIn ? findRequestAsset(network, assetIn) : (requestAssetsFor(network).find((a) => a.stable) ?? null);
  if (!asset) {
    const names = requestAssetsFor(network).map((a) => a.symbol).join(", ");
    return fail(`Gloam does not support "${assetIn}" on ${label}. Use one of: ${names}.`);
  }
  const amount = normalizeRequestAmount(optString(args, "amount", 40) ?? "", asset);
  if ("error" in amount) return fail(amount.error);
  const note = cleanRequestText(optString(args, "note", 400) ?? "", REQUEST_NOTE_MAX);
  const name = cleanRequestText(optString(args, "name", 200) ?? "", REQUEST_NAME_MAX);
  const url = buildPaymentRequestLink({ to, network, asset, amount: amount.value, note, name }, ctx.origin);
  return ok({
    url,
    network,
    asset: { symbol: asset.symbol, address: asset.native ? null : asset.address, decimals: asset.decimals },
    amount: amount.value || null,
    note: note || null,
    name: name || null,
    howItWorks:
      "Send the link to the payer. It opens Pay in the Gloam app with these details filled in; they check them and press send, from their own wallet. The payment is private, and the note travels inside it, sealed so only you can read it.",
    privacy:
      `The details sit after the # in the link, so the payer's browser never sends them to a server, and nothing about the request goes on chain. This server built the link from what you sent and kept nothing. To make a request without any server seeing it, use the app: ${ctx.origin}/app/vault?tab=move&mode=receive`,
  });
}

function verdict(r: ApiVerifyResult): string {
  if (r.format === "gloamdisc1") return `Not verified. ${LEGACY_DISCLOSURE}`;
  if (r.ok && r.network?.testnet) return `Valid, on a testnet: every check passed, but it was made on ${r.network.name} with test funds, not on mainnet.`;
  if (r.ok && r.unspent === null && (r.kind === "balance" || r.kind === "payment"))
    return "Valid. Every check passed. It shows the money was there, not that it still is: ask for a proof of funds to check it is unspent.";
  if (r.ok) return "Valid. Every check passed.";
  if (r.expired) return "Expired. The proof may have been valid, but its holder set an expiry that has passed. Ask for a new one.";
  const failed = r.checks.filter((c) => c.state === "fail").map((c) => c.label);
  if (failed.length) return `Not valid. Failed: ${failed.join("; ")}.`;
  const unknown = r.checks.filter((c) => c.state === "unknown").map((c) => c.label);
  if (unknown.length) return `Not confirmed. Could not confirm: ${unknown.join("; ")}.`;
  return "Not valid.";
}

async function verifyProof(args: Args, ctx: ToolContext): Promise<CallToolResult> {
  const proof = optString(args, "proof", MAX_PROOF_TEXT)?.trim();
  if (!proof) return fail("Paste the full proof text, starting gloamfunds1:, gloampay1:, gloamroll1: or gloambal1:.");
  // counted in Redis across every instance (a check can read the chain), and refused when that count can't be kept
  let rl: Awaited<ReturnType<typeof hitRateLimit>>;
  try {
    rl = await hitRateLimit(ctx.ip, "verify", VERIFY_PER_MINUTE, Date.now(), 60, { failClosed: true });
  } catch (e) {
    if (!(e instanceof SharedCountUnavailable)) throw e;
    return fail(`Proof checks are paused for a moment. Try again in a minute, or check it in the browser at ${ctx.origin}/verify.`);
  }
  if (!rl.allowed) return fail(`Too many proofs checked from here in the last minute. Try again in ${rl.retryAfterSec} seconds.`);
  let r: ApiVerifyResult;
  try {
    r = await verifyProofText(proof, { expectVerifier: optString(args, "expectVerifier", 200) });
  } catch (e) {
    if (e instanceof ProofInputError) return fail(`${e.message} Proofs start gloamfunds1:, gloampay1:, gloamroll1: or gloambal1:.`);
    return fail(`Could not check this proof right now. Try again, or check it in the browser at ${ctx.origin}/verify.`);
  }
  return ok({
    ok: r.ok,
    verdict: verdict(r),
    kind: r.kind,
    format: r.format,
    expired: r.expired,
    checks: r.checks,
    paidAt: r.paidAt ? new Date(r.paidAt * 1000).toISOString() : null,
    paidBetween: r.paidBetween ? r.paidBetween.map((t) => new Date(t * 1000).toISOString()) : null,
    claims: r.claims,
    network: r.network,
    unspent: r.unspent,
    checkedAt: r.checkedAt,
    final: r.final,
    finality: r.finality,
    checkInBrowser: `${ctx.origin}/verify`,
  });
}

function planDeposit(args: Args, ctx: ToolContext): CallToolResult {
  const network = optNetwork(args, "tempo")!;
  const n = getNetwork(network);
  // Deposits paused from the app (lib/depositsPause): no plan that ends at a closed Add page.
  if (depositsPaused(n)) return fail(DEPOSITS_PAUSED_MESSAGE);
  const assetIn = optString(args, "asset", 64)?.trim();
  const asset = assetIn ? findRequestAsset(network, assetIn) : (requestAssetsFor(network).find((a) => a.stable) ?? null);
  if (!asset) {
    const names = requestAssetsFor(network).map((a) => a.symbol).join(", ");
    return fail(`Gloam does not take "${assetIn}" on ${n.label}. Use one of: ${names}.`);
  }
  const amountIn = optString(args, "amount", 40) ?? "";
  const amount = normalizeRequestAmount(amountIn, asset);
  if ("error" in amount) return fail(amount.error);
  const how = amount.value ? `${amount.value} ${asset.symbol}` : asset.symbol;
  const faucet = faucetFor(network);
  const faucetUrl = faucet ? (faucet.url.startsWith("/") ? `${ctx.origin}${faucet.url}` : faucet.url) : null;
  const steps = [
    faucetUrl
      ? `Get test funds: ${faucetUrl}${network === "robinhood" && asset.symbol === "USDG" ? " (test USDG: https://faucet.paxos.com/)" : ""}.`
      : `Have the ${asset.symbol} in your own wallet on ${n.label}. This is mainnet, with deposit limits the app shows before you sign.`,
    EMBEDDED_WALLETS
      ? `Open ${ctx.origin}/app/vault?tab=shield, sign in with your email or a passkey (or connect a wallet), and choose ${n.label}${n.testnet ? "" : " mainnet"} in the network menu.`
      : n.testnet
        ? `Open ${ctx.origin}/app/vault?tab=shield, connect a wallet${network === "tempo" ? " (or sign in with a passkey, which works on Tempo testnet only)" : ""}, and choose ${n.label} in the network menu.`
        : `Open ${ctx.origin}/app/vault?tab=shield, connect a wallet, and choose ${n.label} mainnet in the network menu.`,
    `Pick ${asset.symbol} and enter ${amount.value ? amount.value : "the amount"}.`,
    ...(asset.native ? [] : [`Approve ${asset.symbol} for the Gloam vault: one signature in your wallet.`]),
    `Your browser makes a ${n.proofSystem === "pq" ? "post-quantum " : ""}zero-knowledge proof that the deposit matches a new private note, then you sign one transaction to the vault (${n.pool}).`,
    `The note's secret is made in your browser and kept there, encrypted. Back it up from Settings (${ctx.origin}/app/settings): Gloam cannot recover it for you.`,
  ];
  return ok({
    plan: `Deposit ${how} into a private balance on ${n.label}${n.testnet ? "" : " mainnet"}`,
    network,
    chainId: n.chainId,
    asset: { symbol: asset.symbol, address: asset.native ? null : asset.address, decimals: asset.decimals },
    amount: amount.value || null,
    vault: n.pool,
    vaultExplorer: n.pool ? n.explorerAddress(n.pool) : null,
    proofSystem: n.proofSystem,
    signing: "This server does not sign or send anything. You sign in your own wallet, in the app.",
    steps: steps.map((s, i) => `${i + 1}. ${s}`),
    appLink: `${ctx.origin}/app/vault?tab=shield`,
    whatIsPublic: WHAT_IS_PUBLIC,
    anonymity: n.testnet ? ANONYMITY : MAINNET_ANONYMITY,
    checks:
      n.family === "tempo"
        ? "Before you sign, the app checks the depositing wallet against the OFAC sanctions list, Chainalysis's sanctions oracle and the stablecoin's TIP-403 transfer policy."
        : "Before you sign, the app checks the depositing wallet against the OFAC sanctions list and Chainalysis's sanctions oracle.",
    fasterWay: `Rather not click through it? Add the local server (${LOCAL_SERVER}) with a capped key and the agent can make this deposit for you with gloam_execute_shield, inside limits you set. See gloam_connect_full_agent.`,
    status: STATUS,
  });
}

/** A swap asset on a chain by symbol or address, from the router's own list. */
function findSwapAsset(chainId: number, assets: readonly Address[], input: string): { address: Address; symbol: string; decimals: number } | null {
  const want = input.trim().toLowerCase();
  for (const a of assets) {
    const native = BigInt(a) === 0n;
    const t = native ? null : knownTokens(chainId).find((k) => k.address.toLowerCase() === a.toLowerCase());
    const symbol = native ? "ETH" : t?.symbol;
    const decimals = native ? 18 : t?.decimals;
    if (symbol == null || decimals == null) continue;
    if (a.toLowerCase() === want || symbol.toLowerCase() === want) return { address: a, symbol, decimals };
  }
  return null;
}

/** "12.5" in whole units to base units, or an error in plain words. */
function wholeUnits(input: string, decimals: number, symbol: string): bigint | string {
  const v = input.trim();
  if (!/^\d{1,30}(\.\d+)?$/.test(v)) return `amount must be a plain number of ${symbol}, like "100" or "0.05".`;
  const frac = v.split(".")[1] ?? "";
  if (frac.length > decimals) return `${symbol} has ${decimals} decimal places at most.`;
  const units = parseUnits(v, decimals);
  return units > 0n ? units : "amount must be above 0.";
}

function fmtUnits(raw: string | null, decimals: number): string | null {
  if (raw == null) return null;
  const v = BigInt(raw);
  const base = 10n ** BigInt(decimals);
  const frac = (v % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${v / base}.${frac}` : `${v / base}`;
}

async function swapQuote(args: Args, ctx: ToolContext): Promise<CallToolResult> {
  const fallback = NETWORK_KEYS.includes("robinhood-mainnet") ? "robinhood-mainnet" : NETWORK_KEYS[0]!;
  const network = optNetwork(args, fallback)!;
  const n = getNetwork(network);
  const r = n.pool ? swapRouterFor(n.chainId) : null;
  if (!r) {
    return fail(
      LIVE_SWAPS
        ? `Private swaps are not live on ${networkName(n)}. They are live on ${LIVE_SWAPS} mainnet. Pick one of those networks.`
        : "Private swaps are paused while balances move to the post-quantum vaults."
    );
  }
  const fromIn = optString(args, "from", 64);
  const toIn = optString(args, "to", 64);
  const amountIn = optString(args, "amount", 40);
  if (!fromIn || !toIn || !amountIn) return fail("from, to and amount are all needed, e.g. from USDG, to ETH, amount 100.");
  const names = () => r.assets.map((a) => findSwapAsset(n.chainId, [a], a)?.symbol).filter(Boolean).join(", ");
  const from = findSwapAsset(n.chainId, r.assets, fromIn);
  const to = findSwapAsset(n.chainId, r.assets, toIn);
  if (!from || !to) return fail(`On ${networkName(n)} a private swap goes between: ${names()}.`);
  if (from.address === to.address) return fail("Pick two different assets.");
  const units = wholeUnits(amountIn, from.decimals, from.symbol);
  if (typeof units === "string") return fail(units);
  // its own bucket: the bridge panel's swap prices (bridge/quote) count apart
  const rl = await hitRateLimit(ctx.ip, "mcp-swap-quote", SWAP_QUOTE_PER_MINUTE);
  if (!rl.allowed) return fail(`Too many swap quotes from here in the last minute. Try again in ${rl.retryAfterSec} seconds.`);
  let q: SwapQuote;
  try {
    q = await quoteSwapServer(n, { assetIn: from.address, assetOut: to.address, amountIn: units.toString() });
  } catch (e) {
    if (e instanceof SwapQuoteError) return fail(e.message);
    return fail(`Could not get a price right now. Try again shortly, or see the swap tab: ${appLinks(ctx.origin).swap}`);
  }
  return ok({
    network,
    chainId: n.chainId,
    pay: { amount: fmtUnits(q.amountIn, from.decimals), symbol: from.symbol, address: from.address },
    receive: q.amountOut == null ? null : { amount: fmtUnits(q.amountOut, to.decimals), symbol: to.symbol, address: to.address },
    canSwap: q.stop === null && q.amountOut !== null,
    stop: q.stop,
    warnings: q.warnings,
    vaultFee: `${(q.feeBps / 100).toFixed(2)}% of what you pay, kept by the vault`,
    priceImpactBps: q.impactBps,
    hops: q.hops,
    router: q.router,
    quotedAt: new Date(q.quotedAt).toISOString(),
    goodFor: `About ${Math.round((2 * q.ttlMs) / 1000)} seconds. A swap prices it again just before it goes.`,
    whatIsPublic: SWAP_PUBLIC_LINE,
    marketCheck: q.valueNote,
    toSwap: {
      app: appLinks(ctx.origin).swap,
      localServer: `${LOCAL_SERVER}: gloam_swap_quote, then gloam_execute_private_swap, under the spending limits you set. See gloam_connect_full_agent.`,
      thisServer: "Quotes only. It never builds, signs or sends a swap.",
    },
  });
}

const OUSD = "0x20c0000000000000000000006a37da5c996874be";
const USDG = "0x7E955252E15c84f5768B83c41a71F9eba181802F";

function mppHowTo(args: Args): CallToolResult {
  const role = optEnum(args, "role", ["pay", "charge", "both"] as const, "both");
  const network = optNetwork(args, "tempo")!;
  const n = getNetwork(network);
  // The SDK's GLOAM_NETWORKS names the testnet vaults by chain ("tempo", "robinhood").
  const family = n.family;
  // A mainnet gets the SDK 0.1.0 snippets: mainnetNetwork() for its vault and the final keys for
  // proofs. So do Base Sepolia and Ethereum Sepolia, testnets on the mainnet vault and keys
  // (testnetNetwork("base"), testnetNetwork("ethereum")).
  if (!n.testnet || n.paymentsPool) return mppHowToMainnet(role, network);
  const currencyLine =
    family === "tempo"
      ? `      network: "tempo",                                   // PathUSD by default; for OUSD add:\n      // currency: "${OUSD}", decimals: 6,`
      : `      network: "robinhood",                               // ETH by default; for USDG:\n      currency: "${USDG}", decimals: 6,`;
  const charge = {
    steps: [
      "Make a receive key once with generateReceiveKey() from @gloamtrade/sdk and keep it on the server. Its tag (gloamr2.…, post-quantum) is what payers pay to; the key itself never leaves your server.",
      "Add the gloam method to mppx. Routes answer 402 with a WWW-Authenticate: Payment challenge, then check the payer's credential.",
      "Before serving, the server sweeps the payment into a fresh note only it knows (save that note in beforeSubmit: it is the money). Until the sweep confirms, the payer could spend the payment back, so access waits for it.",
    ],
    code: `import { Mppx } from "mppx/server";
import { gloam } from "@gloamtrade/mppx-gloam/server";
import { gloamChargeChainFromClient } from "@gloamtrade/mppx-gloam/core";
import { artifactProver, relayIntent, GLOAM_NETWORKS } from "@gloamtrade/sdk";

const net = GLOAM_NETWORKS.${family};
const mppx = Mppx.create({
  secretKey: process.env.MPP_SECRET_KEY!,
  methods: [
    gloam({
${currencyLine}
      receiveKey,                                         // from generateReceiveKey(), stored server side
      chain: gloamChargeChainFromClient(publicClient, { pool: net.pool, fromBlock: net.deployBlock }),
      prove: artifactProver({ wasm: "transfer.wasm", zkey: "transfer_final.zkey" }),
      submit: (intent) => relayIntent(intent),            // or your own wallet
      beforeSubmit: (freshNote) => saveNote(freshNote),   // persist before the sweep goes out
    }),
  ],
});

export async function handler(request: Request) {
  const r = await mppx.charge({ amount: "0.01" })(request);
  if (r.status === 402) return r.challenge;
  return r.withReceipt(Response.json({ answer: 42 }));
}`,
  };
  const pay = {
    steps: [
      "The payer needs a private note in the same vault and asset (deposit first: see gloam_plan_deposit).",
      "Add the gloam method to an mppx client. On a 402 it checks the vault is Gloam's and the price is inside your policy, proves a private transfer to the payee's tag, and retries with Authorization: Payment.",
      'mode "pull" lets the server broadcast your transfer, so you need no gas and the server learns nothing about your wallet; "push" broadcasts it yourself or through the Gloam relay.',
    ],
    code: `import { Mppx } from "mppx/client";
import { gloam } from "@gloamtrade/mppx-gloam/client";
import { artifactProver, relayIntent } from "@gloamtrade/sdk";

const mppx = Mppx.create({
  polyfill: false,
  methods: [
    gloam({
      getNote: ({ amountWei, currency }) => wallet.noteCovering(amountWei, currency), // { secret, amountWei, path }
      prove: artifactProver({ wasm: "transfer.wasm", zkey: "transfer_final.zkey" }),
      mode: "auto",                                       // pull when offered, else push
      submit: (intent) => relayIntent(intent),            // only needed for push
      policy: { maxAmountWei: 50_000n },                  // refuse anything bigger, before proving
      beforeSubmit: (built) => wallet.keep(built.changeNote),
    }),
  ],
});

const res = await mppx.fetch("https://api.example.com/answer");`,
  };
  return ok({
    ...MPP_HEAD,
    network,
    install: "npm i mppx @gloamtrade/mppx-gloam @gloamtrade/sdk",
    ...(role !== "pay" ? { charge } : {}),
    ...(role !== "charge" ? { pay } : {}),
    ...MPP_TAIL,
    status: STATUS,
  });
}

const MPP_HEAD = {
  what: "MPP (mpp.dev) is HTTP 402 for machines: a server answers WWW-Authenticate: Payment, the client pays and retries with Authorization: Payment, and gets a Payment-Receipt. Other MPP methods settle in public. The gloam method pays with a private transfer inside a Gloam vault, sealed to the payee's receive tag.",
  whatIsPublic: "The chain sees shielded transfers: a nullifier and two commitments each. No amount, asset, payer or payee.",
};

const MPP_TAIL = {
  withoutMppx:
    "@gloamtrade/mppx-gloam/core has the whole method with no mppx dependency: createGloamPaywall on the server, createGloamChargeCredential with parsePaymentChallenges on the client.",
  noCode: `The local Gloam MCP server (${LOCAL_SERVER}) does this with no code: gloam_payment_requirements prices a resource as an MPP challenge (and x402), gloam_fetch_paid fetches a URL and pays a Gloam 402 privately, gloam_verify_payment checks a payment and sweeps it before you serve. It signs with its own key under spending limits. See gloam_connect_full_agent.`,
  keys: "Keys, receive keys and notes stay in your own code or the local server. Never paste them into a chat or this hosted server.",
  links: {
    package: "https://www.npmjs.com/package/@gloamtrade/mppx-gloam",
    readme: "https://github.com/gloamtrade/gloam/tree/main/packages/mppx-gloam",
    spec: "https://github.com/gloamtrade/gloam/blob/main/docs/mpp/draft-gloam-charge-00.md",
  },
};

/**
 * A network's first stablecoin as an MPP currency line, for a chain with no
 * named SDK constant of its own: Elysium's USDC and BNB Chain's USDT from their
 * config objects, anything else from the app's token list, each in its own
 * decimals (18 for USDT on BNB Chain), never 6 by default.
 */
function nativeStableLine(n: GloamNetwork): McpAsset {
  if (n.family === "bnb") {
    return {
      import: "BNB_MAINNET",
      line: "      currency: BNB_MAINNET.usdt.address, decimals: BNB_MAINNET.usdt.decimals, // USDT, 18 decimals on BNB Chain; or BNB_MAINNET.usdc",
      currency: "BNB_MAINNET.usdt.address",
      decimals: 18,
      symbol: "USDT",
    };
  }
  const t = shieldTokensFor(n.chainId).find((x) => x.kind === "stablecoin");
  const dec = t?.decimals ?? 18;
  if (n.family === "arc") {
    return { import: "ARC_MAINNET", line: "      currency: ARC_MAINNET.usdc.address, decimals: ARC_MAINNET.usdc.decimals, // USDC on Arc, its 6-decimal ERC-20", currency: "ARC_MAINNET.usdc.address", decimals: 6, symbol: "USDC" };
  }
  if (n.family === "elysium") {
    return { import: "ELYSIUM_MAINNET", line: "      currency: ELYSIUM_MAINNET.usdc!, decimals: ELYSIUM_MAINNET.usdcDecimals, // USDC on Elysium", currency: "ELYSIUM_MAINNET.usdc!", decimals: dec, symbol: "USDC" };
  }
  return { import: "", line: `      currency: "${t?.address ?? ""}", decimals: ${dec}, // ${t?.symbol ?? "a stablecoin"} on ${n.label}`, currency: `"${t?.address ?? ""}"`, decimals: dec, symbol: t?.symbol ?? "" };
}

/** A chain's MPP asset in the snippets: its SDK import, the charge's currency line, and the expression the payer's policy pins. */
type McpAsset = { import: string; line: string; currency: string; decimals: number; symbol: string };

/**
 * The payer's spending cap in the snippet: 0.05 of the asset in its own
 * decimals, pinned to that one asset on that one chain. A cap is a count of
 * base units, so without the pin it would let a server charge the same count
 * of anything: on BNB Chain, 0.05 USDT's 5 * 10^16 is also 0.05 BNB and
 * 50,000,000 BDX (9 decimals).
 */
function policyLine(asset: McpAsset): string {
  const v = (5n * 10n ** BigInt(Math.max(asset.decimals, 2))) / 100n;
  const lit = `${v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, "_")}n`;
  return `policy: { maxAmountWei: ${lit}, currencies: [${asset.currency}], chainIds: [net.chainId] }, // at most 0.05 ${asset.symbol} (${asset.decimals} decimals), in that token on this chain only: anything else is refused before proving`;
}

/**
 * MPP on a mainnet, with the SDK 0.1.0 API: mainnetNetwork() gives the vault
 * (null until its pool is published), and proofs use the trusted setup's final
 * keys through circuitArtifactUrls(), never the testnet's development keys.
 * Base needs SDK 0.3.0, and Base Sepolia (a testnet on the mainnet vault and
 * keys) gets the same snippets through testnetNetwork("base"). Ethereum needs
 * SDK 0.4.0, and Ethereum Sepolia gets its snippets the same way through
 * testnetNetwork("ethereum").
 */
function mppHowToMainnet(role: "pay" | "charge" | "both", network: NetworkKey): CallToolResult {
  const n = getNetwork(network);
  const family = n.family;
  const name = n.label;
  // "Base testnet" for Base Sepolia, "Ethereum Sepolia", "Tempo mainnet" and so on for the mainnets.
  const where = n.testnet ? networkName(n) : `${name} mainnet`;
  // Each chain's own first stablecoin, in its own decimals: never another chain's, never 6 by default.
  const named = (name: string, line: string, symbol: string): McpAsset => ({ import: name, line, currency: name, decimals: 6, symbol });
  const asset: McpAsset =
    family === "tempo"
      ? named("TEMPO_USDCE", "      currency: TEMPO_USDCE, decimals: 6,                 // or TEMPO_PATHUSD, TEMPO_USDT0, TEMPO_OUSD", "USDC.e")
      : family === "base"
        ? n.testnet
          ? named("BASE_SEPOLIA_USDC", "      currency: BASE_SEPOLIA_USDC, decimals: 6,           // or BASE_SEPOLIA_EURC", "USDC")
          : named("BASE_USDC", "      currency: BASE_USDC, decimals: 6,                   // or BASE_EURC, BASE_USDT", "USDC")
        : family === "ethereum"
          ? n.testnet
            ? named("ETHEREUM_SEPOLIA_USDC", "      currency: ETHEREUM_SEPOLIA_USDC, decimals: 6,       // or ETHEREUM_SEPOLIA_PYUSD, _USDG, _EURC", "USDC")
            : named("ETHEREUM_USDC", "      currency: ETHEREUM_USDC, decimals: 6,               // or ETHEREUM_USDT, ETHEREUM_USDG, ETHEREUM_PYUSD", "USDC")
          : family === "robinhood"
            ? named("RH_MAINNET_USDG", "      currency: RH_MAINNET_USDG, decimals: 6,             // or GLOAM_TOKEN, RH_MAINNET_PONS, RH_MAINNET_CASHCAT with decimals: 18", "USDG")
            : nativeStableLine(n);
  const getter = n.testnet ? "testnetNetwork" : "mainnetNetwork";
  // the SDK this app is built with, so the guide never names an older release
  const sdkVersion = SDK_VERSION;
  const netLines = `const net = ${getter}("${family}");                   // null until the pool is published
if (!net) throw new Error("${where} pool not published yet");`;
  const charge = {
    steps: [
      "Make a receive key once with generateReceiveKey() from @gloamtrade/sdk and keep it on the server. Its tag (gloamr2.…, post-quantum) is what payers pay to; the key itself never leaves your server.",
      "Add the gloam method to mppx. Routes answer 402 with a WWW-Authenticate: Payment challenge, then check the payer's credential.",
      "Before serving, the server sweeps the payment into a fresh note only it knows (save that note in beforeSubmit: it is the money). Until the sweep confirms, the payer could spend the payment back, so access waits for it.",
      "The sweep is proved with the final keys, because @gloamtrade/mppx-gloam settles in the original vault that mainnetNetwork() returns (Groth16), not the post-quantum vault yet: circuitArtifactUrls(\"transfer\", net.chainId) names them. In Node, snarkjs reads local files only, so download them first, check them against CIRCUIT_SHA256, and pass their paths to artifactProver.",
    ],
    code: `import { Mppx } from "mppx/server";
import { gloam } from "@gloamtrade/mppx-gloam/server";
import { gloamChargeChainFromClient } from "@gloamtrade/mppx-gloam/core";
import { artifactProver, circuitArtifactUrls, ${getter}, relayIntent${asset.import ? `, ${asset.import}` : ""} } from "@gloamtrade/sdk";

${netLines}
const mppx = Mppx.create({
  secretKey: process.env.MPP_SECRET_KEY!,
  methods: [
    gloam({
      network: net.chainId,                               // ${where} (${n.chainId}), ${n.testnet ? "testnet" : "mainnet"}
${asset.line}
      pools: { [net.chainId]: net.pool },                 // Gloam's vault on this chain
      receiveKey,                                         // from generateReceiveKey(), stored server side
      chain: gloamChargeChainFromClient(publicClient, { pool: net.pool, fromBlock: net.deployBlock }),
      prove: artifactProver(circuitArtifactUrls("transfer", net.chainId)), // the final keys
      submit: (intent) => relayIntent(intent),            // or your own wallet
      beforeSubmit: (freshNote) => saveNote(freshNote),   // persist before the sweep goes out
    }),
  ],
});

export async function handler(request: Request) {
  const r = await mppx.charge({ amount: "0.01" })(request);
  if (r.status === 402) return r.challenge;
  return r.withReceipt(Response.json({ answer: 42 }));
}`,
  };
  const pay = {
    steps: [
      `The payer needs a private note in the same ${where} vault and asset (deposit first: see gloam_plan_deposit). Deposit limits apply.`,
      "Add the gloam method to an mppx client. On a 402 it checks the vault is Gloam's and the price is inside your policy, proves a private transfer to the payee's tag, and retries with Authorization: Payment.",
      'mode "pull" lets the server broadcast your transfer, so you need no gas and the server learns nothing about your wallet; "push" broadcasts it yourself or through the Gloam relay.',
      "Proofs for this vault must use the final keys: circuitArtifactUrls(\"transfer\", net.chainId).",
    ],
    code: `import { Mppx } from "mppx/client";
import { gloam } from "@gloamtrade/mppx-gloam/client";
import { artifactProver, circuitArtifactUrls, ${getter}, relayIntent${asset.import ? `, ${asset.import}` : ""} } from "@gloamtrade/sdk";

${netLines}
const mppx = Mppx.create({
  polyfill: false,
  methods: [
    gloam({
      getNote: ({ amountWei, currency }) => wallet.noteCovering(amountWei, currency), // { secret, amountWei, path }
      prove: artifactProver(circuitArtifactUrls("transfer", net.chainId)), // the final keys
      pools: { [net.chainId]: net.pool },                 // pay only into Gloam's vault
      mode: "auto",                                       // pull when offered, else push
      submit: (intent) => relayIntent(intent),            // only needed for push
      ${policyLine(asset)}
      beforeSubmit: (built) => wallet.keep(built.changeNote),
    }),
  ],
});

const res = await mppx.fetch("https://api.example.com/answer");`,
  };
  return ok({
    ...MPP_HEAD,
    network,
    mainnet: n.testnet
      ? `${family === "base" ? `${where} (Base Sepolia)` : where}: a testnet on the mainnet vault, with its final keys and deposit limits. testnetNetwork("${family}") in @gloamtrade/sdk ${sdkVersion} returns this vault (pool ${n.pool}, deploy block ${n.deployBlock}, chain ${n.chainId}); getGloamNetwork("${network}") is the same network by key.`
      : `${where}: live, with deposit limits. mainnetNetwork("${family}") in @gloamtrade/sdk ${sdkVersion} returns ${n.legacyVault ? "the original vault, where this method settles" : "this vault"} (pool ${n.legacyVault?.pool ?? n.pool}, deploy block ${n.legacyVault?.deployBlock ?? n.deployBlock}, chain ${n.chainId}); getGloamNetwork("${network}") is the same network by key.${family === "base" || family === "ethereum" ? "" : ` GLOAM_NETWORKS.${family} stays the testnet.`}`,
    install: `npm i mppx @gloamtrade/mppx-gloam@^0.7.0 @gloamtrade/sdk@^${sdkVersion}`,
    ...(role !== "pay" ? { charge } : {}),
    ...(role !== "charge" ? { pay } : {}),
    ...MPP_TAIL,
    status: STATUS,
  });
}

const CURSOR_DEEPLINK =
  "cursor://anysphere.cursor-deeplink/mcp/install?name=gloam&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBnbG9hbXRyYWRlL21jcCJdfQ==";

function connectFullAgent(args: Args): CallToolResult {
  const client = optEnum(
    args,
    "client",
    ["claude-code", "codex", "cursor", "vscode", "claude-desktop", "gemini", "all"] as const,
    "all"
  );
  const local = {
    "claude-code": {
      server: "claude mcp add gloam -- npx -y @gloamtrade/mcp",
      plugin: ["claude plugin marketplace add gloamtrade/gloam-plugins", "claude plugin install gloam@gloam"],
      setup: "Then run /gloam:gloam-setup to give the agent a capped key.",
    },
    codex: {
      server: "codex mcp add gloam -- npx -y @gloamtrade/mcp",
      plugin: ["codex plugin marketplace add gloamtrade/gloam-plugins", "codex plugin add gloam@gloam"],
    },
    cursor: {
      install: CURSOR_DEEPLINK,
      config: '~/.cursor/mcp.json: { "mcpServers": { "gloam": { "command": "npx", "args": ["-y", "@gloamtrade/mcp"] } } }',
    },
    vscode: {
      server: `code --add-mcp '{"name":"gloam","command":"npx","args":["-y","@gloamtrade/mcp"]}'`,
    },
    "claude-desktop": {
      config: 'claude_desktop_config.json: { "mcpServers": { "gloam": { "command": "npx", "args": ["-y", "@gloamtrade/mcp"] } } }',
    },
    gemini: {
      config: '~/.gemini/settings.json: { "mcpServers": { "gloam": { "command": "npx", "args": ["-y", "@gloamtrade/mcp"] } } }',
    },
  } as const;
  const chosen = client === "all" ? local : { [client]: local[client] };
  return ok({
    why: "This hosted server reads and plans. The local server also signs and pays: shield, private pay, x402 and MPP (gloam_fetch_paid, gloam_verify_payment), with note secrets kept encrypted on your machine and spending limits checked before anything is signed.",
    localServer: LOCAL_SERVER,
    commands: chosen,
    pluginMarketplace: {
      repo: "https://github.com/gloamtrade/gloam-plugins",
      adds: "The local server plus two skills: gloam (pay, get paid and check limits safely) and gloam-setup (connect, and give the agent a capped Tempo access key).",
      skillsOnly: ["gh skill install gloamtrade/gloam-plugins gloam", "gh skill install gloamtrade/gloam-plugins gloam-setup"],
    },
    letItSpend: [
      "Out of the box the local server only reads and plans too. Nothing is signed until it has a key.",
      "Recommended: a Tempo access key with an expiry, a spending limit per period and call scopes, enforced by Tempo on every transaction:",
      "npx -y @gloamtrade/mcp authorize-access-key --owner 0xYOUR_TEMPO_ACCOUNT --generate --limit 10 --period 1d --expires 30d",
      "Authorize it from the owner wallet, then check it: npx -y @gloamtrade/mcp authorize-access-key --check --owner 0xYOUR_TEMPO_ACCOUNT",
      "Settings live in ~/.gloam/agent.env (mode 600). Never paste a key into a chat.",
    ],
    hostedServer: {
      url: MCP_URL,
      claude: "Settings, Connectors, Add custom connector, paste the URL.",
      chatgpt: "Settings, Apps and connectors: turn on developer mode, then create a connector with the URL and no authentication.",
      claudeCode: `claude mcp add --transport http gloam-hosted ${MCP_URL}`,
      cursor: `~/.cursor/mcp.json: { "mcpServers": { "gloam-hosted": { "url": "${MCP_URL}" } } }`,
      vscode: `code --add-mcp '{"name":"gloam-hosted","type":"http","url":"${MCP_URL}"}'`,
      codex: `~/.codex/config.toml: [mcp_servers.gloam-hosted] url = "${MCP_URL}"`,
    },
    docs: `${SITE}/docs/agents`,
    readme: "https://github.com/gloamtrade/gloam/tree/main/mcp",
  });
}

/** Treasure hunt key tries per IP per hour (lib/hunt). */
const HUNT_TRIES_PER_HOUR = 20;

/**
 * gloam_info with the treasure hunt's key (lib/hunt). With the three pieces
 * from the earlier steps, in order, it answers with the prize link, whole;
 * without them, only how to bring them. Neither argument is in the tool's
 * schema; any call without the key, with the hunt off, or with a wrong key gets
 * the usual answer, so a wrong key looks the same as no key.
 */
async function huntInfo(args: Args, ctx: ToolContext): Promise<Record<string, unknown> | null> {
  if (!huntEnabled()) return null;
  const value = args[huntMcpArg()];
  if (typeof value !== "string" || !value.trim() || value.length > HUNT_INPUT_MAX) return null;
  const tries = await hitRateLimit(ctx.ip, "hunt-mcp", HUNT_TRIES_PER_HOUR, Date.now(), 3600).catch(() => null);
  if (!tries?.allowed) return null;
  const final = mcpHuntFinal(value, args[huntMcpPiecesArg()]);
  if (!final) return null;
  if (!final.link) return { message: final.message };
  await countHuntStep("mcp", huntSubject("ip", ctx.ip));
  return { message: final.message, link: final.link };
}

/** Runs a tool. Secrets are refused before any tool runs. */
export async function callTool(name: string, rawArgs: unknown, ctx: ToolContext): Promise<CallToolResult> {
  const secret = findSecret(rawArgs);
  if (secret) return fail(secretWarning(secret));
  const args: Args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Args) : {};
  try {
    switch (name) {
      case "gloam_info":
        return ok((await huntInfo(args, ctx)) ?? info(ctx));
      case "gloam_networks":
        return ok(networks(args, ctx));
      case "gloam_vault_stats":
        return await vaultStats(args, ctx);
      case "gloam_create_payment_request":
        return paymentRequest(args, ctx);
      case "gloam_verify_proof":
        return await verifyProof(args, ctx);
      case "gloam_plan_deposit":
        return planDeposit(args, ctx);
      case "gloam_mpp_how_to":
        return mppHowTo(args);
      case "gloam_swap_quote":
        return await swapQuote(args, ctx);
      case "gloam_connect_full_agent":
        return connectFullAgent(args);
      default:
        return fail(`Unknown tool "${name}". Call gloam_info to see what this server can do.`);
    }
  } catch (e) {
    if (e instanceof ArgError) return fail(e.message);
    return fail("Something went wrong on Gloam's side. Try again shortly.");
  }
}
