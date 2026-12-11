import { mainnetNetwork } from "@gloamtrade/sdk";

/**
 * Self-contained facts the MCP server answers with, so it has no runtime
 * dependency on the web app. CHAIN is the Robinhood Chain TESTNET, where the
 * public test-ETH transfer and the shield plan point.
 */

/** Robinhood Chain testnet: where the public test-ETH transfer and the shield plan point. */
export const CHAIN = {
  name: "Robinhood Chain Testnet",
  chainId: 46630,
  rpc: "https://rpc.testnet.chain.robinhood.com",
  explorer: "https://explorer.testnet.chain.robinhood.com",
} as const;

/** Elysium mainnet, once the SDK has every value for it (src/elysium.ts); null before, and nothing here names it. */
const ELYSIUM = mainnetNetwork("elysium");
/** BNB Chain mainnet, once the SDK has its pool (src/bnb.ts); null before, and nothing here names it. */
const BNB = mainnetNetwork("bnb");

/** BNB Chain's limits as its deploy sets them, read from the SDK's list (live values win, gloam_vault_stats). */
function bnbLimitText(): string {
  if (!BNB) return "";
  const join = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? ""));
  const whole = (v: bigint, d: number) => (v / 10n ** BigInt(d)).toLocaleString("en-US");
  const capped = BNB.assets.filter((a) => a.depositLimit !== null && a.depositLimit.perDeposit < 1n << 127n);
  const open = BNB.assets.filter((a) => !capped.includes(a)).map((a) => a.symbol);
  const caps = capped.map((a) => `${a.symbol} at ${whole(a.depositLimit!.perDeposit, a.decimals)} and ${whole(a.depositLimit!.total, a.decimals)}`);
  const parts = [open.length ? `no limit for ${join(open)}` : "", caps.length ? `${open.length ? "with " : ""}${join(caps)}` : ""].filter(Boolean);
  return `, on BNB Chain ${parts.join(", ")}`;
}

/**
 * Honest privacy posture. The MCP server never claims more than the protocol
 * delivers today (this mirrors Gloam's threat-model honesty).
 */
export const PRIVACY_STATUS = {
  network: `Mainnet on Robinhood Chain and Tempo since 21 October 2026, and on Base and Ethereum since 26 October 2026${ELYSIUM ? ", and on Elysium (gas in HYPE)" : ""}${BNB ? ", and on BNB Chain (gas in BNB)" : ""}. The testnets stay up.`,
  provingKeys:
    "Since 9 December 2026 every EVM mainnet vault checks post-quantum proofs: hash-based, with no trusted setup and no proving keys. Notes made before the move stay in the original vaults, which check Groth16 proofs made with the final keys of the 13-contributor trusted setup (drand round 6561386, release ceremony-final), until they are moved (gloam_move_to_new_vault) or cashed out. Base Sepolia checks post-quantum proofs, Ethereum Sepolia the final keys, and the Robinhood Chain and Tempo testnets single-party dev keys. This server proves with the system of the vault a note is in.",
  live: [
    "shield (deposit)",
    "private send and private payments (x402 and MPP)",
    "receiving and sweeping payments",
    "cash out (in the Gloam app and SDK)",
    `private swaps where the network has a swap router (gloam_swap_quote says): on Robinhood Chain, Tempo, Base, Ethereum${BNB ? ", Elysium and BNB Chain" : " and Elysium"} mainnet, from a note in the post-quantum vault, through routers bound to it, once the Gloam relay takes them; who swapped stays private, the tokens and amounts are public`,
  ],
  solana:
    "Solana mainnet (gloam_solana_* tools), through Helius Solana Privacy Rings: a private payment hides the asset and the amount. The two private accounts it moves between are visible, adding money shows the wallet it came from, a cash out shows its destination, asset and amount, and proofs are made by Helius's prover. Sender and recipient are not hidden on Solana.",
  starknet:
    "Starknet mainnet (gloam_starknet_* tools), through Starknet's privacy pool, not open on Gloam yet. Over a channel that is already open a payment hides who paid, who was paid and the amount. The first payment to someone shows their private account, adding money shows the account and the amount, and a cash out shows the destination and the amount. The pool's auditor key can read an account's private activity (registering stores its viewing key encrypted to it; it cannot spend), and proofs are made by Starkscan's prover, which sees what it proves.",
  disabled: ["the old sealed trade: retired on every network"],
  notLive: ["the old sealed trade"],
  review:
    "The contracts and circuits were reviewed internally before launch, with no Critical or High findings open. Kann Audits reviewed the vault contracts (report, 1 November 2026: gloam.trade/security) and found no Critical, High or Medium issues. The swap routers, circuits, app, relay, this server and the SDK were not part of that review, nor were the post-quantum verifiers, the move routers and GloamProofStage, which have had no outside review yet.",
  mainnetLimits: `Deposit limits, as the vaults set them on 10 December 2026: no limit for the stablecoins and ETH on Tempo, Base and Ethereum, or for USDG, GLOAM, PONS and CASHCAT on Robinhood Chain; 11 and 110 for ETH on Robinhood Chain, 400,000 and 4,000,000 for AI and 1,000,000 and 10,000,000 for ORBIO${ELYSIUM ? ", 500 and 25,000 for USDC on Elysium, 12 and 600 for HYPE and 1,400 and 70,000 for KNTQ there" : ""}${bnbLimitText()}. gloam_vault_stats reads the live limits. Private payments and cash outs are never limited. Raising a limit or adding an asset waits a public 3-day timelock; the owner can lower limits or close deposits at once.`,
  fees: "Direct deposits and private payments are free. Cashing out costs 0.5%.",
  operator: `No admin withdraw: notes leave the pool only with an unshield proof. Each mainnet vault, the original and the post-quantum one alike, is owned by a VaultOwnerGuard: it passes deposit limit and fee changes (raising either waits a public 3-day timelock) and cannot replace a proof checker or hand the vault on. The Gloam Owner Safe (2 of 3) controls the guards${ELYSIUM ? "; on Elysium the owner wallet does" : ""}. The Gloam relay, run by the team, only submits already-proven transactions and pays gas; it cannot move or redirect money.`,
  whatIsPublic:
    "The shield deposit and any cash-out are public transactions (amount and address visible). What stays hidden is the link between them, your holdings inside the pool, and the amounts and parties of in-pool payments.",
  anonymitySet:
    "thin on a new pool, and the mainnet pools are new. Unlinkability is only as strong as the crowd of notes to hide among. Do not treat a cash-out as fully private until the pool has real volume, and do not cash out the same amount you just deposited.",
  execution:
    "gloam_execute_shield performs a real private deposit (mints a note, generates the proof server-side, post-quantum on a network whose vault moved, and broadcasts shieldBound) when GLOAM_AGENT_PRIVATE_KEY is set, on mainnet too when the network is a -mainnet one. gloam_execute_private_swap proves a private swap here and sends it through the Gloam relay, never from this server's wallet.",
} as const;
