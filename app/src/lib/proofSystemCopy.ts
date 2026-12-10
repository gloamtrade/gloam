/**
 * What the pages say about how vault proofs are checked, from this build's
 * networks (lib/pqVaults). A network whose vault moved (NEXT_PUBLIC_PQ_VAULTS
 * on and its row filled in the SDK's PQ_VAULTS) checks post-quantum proofs:
 * hash-based, with no trusted setup and no proving keys. Its old vault still
 * checks Groth16 proofs made with the ceremony's final keys, for the notes left
 * there until their owner moves them. With the switch off, every line here says
 * the final keys, as it did before the move.
 *
 * Shareable proofs (funds, payment, payroll total) are not vault proofs: they
 * stay Groth16 on the ceremony's keys either way (lib/proofs/artifacts).
 */
import { NETWORK_KEYS, getNetwork } from "./networks";

const NETS = NETWORK_KEYS.map(getNetwork);
const MAINNETS = NETS.filter((n) => !n.testnet);

const andList = (names: string[]) =>
  names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** Testnet names as the docs write them (a testnet's `label` is its chain's name). */
const TESTNET_NAME: Record<number, string> = {
  84532: "Base Sepolia",
  11155111: "Ethereum Sepolia",
  46630: "Robinhood Chain testnet",
  42431: "Tempo Moderato",
  99801: "Elysium testnet",
};
const testnetName = (n: { chainId: number; label: string }) => TESTNET_NAME[n.chainId] ?? `${n.label} testnet`;

/** The verb for a list of names: `one` for a single name ("Base Sepolia checks"), `many` for a list ("check"). */
export const agree = (names: string, one: string, many: string) => (names.includes(" and ") ? many : one);

/** The live mainnets whose vault checks post-quantum proofs. */
const PQ_MAINNET_NETS = MAINNETS.filter((n) => n.proofSystem === "pq");

/** True once any mainnet vault checks post-quantum proofs. */
export const PQ_MAINNET = PQ_MAINNET_NETS.length > 0;

/** True when every live mainnet vault does. */
export const PQ_EVERY_MAINNET = PQ_MAINNET && PQ_MAINNET_NETS.length === MAINNETS.length;

/** The mainnets whose vault checks post-quantum proofs, as words: "Robinhood Chain, Base, BNB Chain, Tempo, Ethereum and Elysium". */
export const PQ_MAINNET_NAMES = andList(PQ_MAINNET_NETS.map((n) => n.label));

/**
 * The mainnets that moved: a post-quantum vault with the old one next to it and a move
 * router. A network born post-quantum (Arc: one vault, never an old one) is not among them.
 */
const PQ_MOVED_NETS = PQ_MAINNET_NETS.filter((n) => n.legacyVault);
const BORN_PQ_NETS = PQ_MAINNET_NETS.filter((n) => !n.legacyVault);

/** The moved mainnets, as words. */
export const PQ_MOVED_NAMES = andList(PQ_MOVED_NETS.map((n) => n.label));

/** True when every mainnet that had an old vault moved (the born post-quantum ones never had one). */
export const PQ_EVERY_MOVED = PQ_MOVED_NETS.length > 0 && PQ_MOVED_NETS.length + BORN_PQ_NETS.length === MAINNETS.length;

/** The mainnets born post-quantum, as words: "Arc" once it is on. "" when none. */
export const PQ_BORN_NAMES = andList(BORN_PQ_NETS.map((n) => n.label));

/** The testnets that moved, as words: "Base Sepolia". "" when none did. */
export const PQ_TESTNET_NAMES = andList(NETS.filter((n) => n.testnet && n.proofSystem === "pq").map(testnetName));

/** True when Base Sepolia's vault checks post-quantum proofs. */
export const BASE_SEPOLIA_PQ = NETS.some((n) => n.chainId === 84532 && n.proofSystem === "pq");

/**
 * The testnets that still prove with the ceremony's final keys, as words:
 * "Base Sepolia and Ethereum Sepolia" before the move, "Ethereum Sepolia" after
 * Base Sepolia moved. "" when none does.
 */
export const FINAL_KEY_TESTNET_NAMES = andList(
  NETS.filter((n) => n.testnet && n.ceremony === "production" && n.proofSystem !== "pq").map(testnetName)
);

/** One sentence: how mainnet vaults check proofs in this build. */
export const MAINNET_PROOFS_SENTENCE = !PQ_MAINNET
  ? "Mainnet proofs use the final keys from the 13-contributor trusted setup."
  : PQ_EVERY_MAINNET
    ? "Every mainnet vault checks post-quantum proofs: hash-based, with no trusted setup and no proving keys."
    : `The vaults on ${PQ_MAINNET_NAMES} check post-quantum proofs: hash-based, with no trusted setup and no proving keys. The other mainnets use the final keys from the 13-contributor trusted setup.`;

/** One sentence on the old vaults once any mainnet moved; "" before. */
export const OLD_VAULTS_SENTENCE = PQ_MAINNET
  ? "Notes made before the move stay in the old vaults, which check Groth16 proofs made with the final keys from the 13-contributor trusted setup, until their owner moves them."
  : "";
