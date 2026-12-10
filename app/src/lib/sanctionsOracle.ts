/**
 * Chainalysis's on-chain sanctions oracle, read on the server for
 * lib/screeningServer (and through it /api/screen, the relay and the bridge
 * and cash-out routes).
 *
 * A contract on Ethereum mainnet that Chainalysis keeps up to date with the
 * addresses on sanctions lists: isSanctioned(address) is true for a listed one.
 * Reading it is free and needs no key: one eth_call through the server's
 * Ethereum RPC (lib/serverRpc: GLOAM_RPC_URL_1 first when it is set, the public
 * RPCs behind it). An EVM address is the same on every EVM chain, so one read
 * on Ethereum screens a wallet for every EVM network Gloam runs on. Solana and
 * Starknet addresses are not EVM addresses and are never sent here.
 *
 * On by default. SCREENING_CHAINALYSIS_ORACLE set to 0, false, off or no turns
 * it off (server env only).
 *
 * Failure policy: a read that fails, answers something that isn't a bool, or
 * takes longer than ORACLE_DEADLINE_MS counts as no hit, so the OFAC snapshot's
 * answer stands. An Ethereum RPC outage never blocks a wallet the snapshot
 * allows, and never unblocks one it blocks. Each miss is logged as
 * gloam_screen_oracle_unavailable, without the address. A hit blocks exactly as
 * a snapshot hit does. Answers are kept per instance for an hour; a miss is not
 * kept, so the next screen asks again.
 *
 * What leaves the server: the address, inside a read-only call to an Ethereum
 * RPC node. Nothing is written on chain, and the request goes to the RPC node,
 * not to Chainalysis. Addresses are never logged.
 */
import { createPublicClient, type Address } from "viem";
import { getNetwork } from "./networks";
import { normalizeAddress } from "./screening";
import { serverTransport } from "./serverRpc";

/** The oracle's address on Ethereum mainnet (chain 1). */
export const CHAINALYSIS_ORACLE_ADDRESS: Address = "0x40C57923924B5c5c5455c48D93317139ADDaC8fb";
export const CHAINALYSIS_ORACLE_CHAIN_ID = 1;

/** The kill switch. Any other value, or none, leaves the oracle on. */
export const ORACLE_SWITCH_ENV = "SCREENING_CHAINALYSIS_ORACLE";

/** The longest a screen waits for the oracle before the snapshot's answer stands. */
export const ORACLE_DEADLINE_MS = 3_000;
const RPC_TIMEOUT_MS = 2_500;
const CACHE_MS = 60 * 60_000;
const CACHE_MAX = 5_000;

const ORACLE_ABI = [
  {
    type: "function",
    name: "isSanctioned",
    stateMutability: "view",
    inputs: [{ name: "addr", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

/** Whether the oracle names `address` as sanctioned. Throws when it can't be read. */
export type SanctionsOracleReader = (address: Address) => Promise<boolean>;

/** One address's answer: "unavailable" when the read failed or ran out of time. */
export type OracleAnswer = "listed" | "clear" | "unavailable";

const cache = new Map<string, { at: number; listed: boolean }>();
let override: SanctionsOracleReader | null = null;
let live: SanctionsOracleReader | null = null;

/** True unless SCREENING_CHAINALYSIS_ORACLE turns the oracle off. */
export function chainalysisOracleEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const flag = env[ORACLE_SWITCH_ENV]?.trim().toLowerCase();
  return !(flag && ["0", "false", "off", "no"].includes(flag));
}

/** Swap the RPC reader (self-tests, scripts). Pass null to restore the real one. Clears the cache. */
export function setSanctionsOracleReader(reader: SanctionsOracleReader | null): void {
  override = reader;
  cache.clear();
}

function reader(): SanctionsOracleReader {
  if (override) return override;
  if (live) return live;
  const net = getNetwork("ethereum-mainnet");
  const client = createPublicClient({
    chain: net.chain,
    ccipRead: false,
    transport: serverTransport(net, { timeout: RPC_TIMEOUT_MS, retryCount: 0 }),
  });
  live = (address) =>
    client.readContract({ address: CHAINALYSIS_ORACLE_ADDRESS, abi: ORACLE_ABI, functionName: "isSanctioned", args: [address] });
  return live;
}

class OracleTimeout extends Error {
  constructor() {
    super("The sanctions oracle took too long to answer.");
    this.name = "OracleTimeout";
  }
}

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // cleared as soon as the read settles, so it never holds a process open longer than the read
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OracleTimeout()), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/**
 * Ask the oracle about one address. Never throws: a failure or a timeout is
 * "unavailable" (logged without the address) and is not cached.
 */
export async function readSanctionsOracle(address: string, deadlineMs = ORACLE_DEADLINE_MS): Promise<OracleAnswer> {
  const a = normalizeAddress(address);
  if (!a) return "clear";
  const cached = cache.get(a);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.listed ? "listed" : "clear";
  try {
    const listed = await withDeadline(reader()(a as Address), deadlineMs);
    if (typeof listed !== "boolean") throw new TypeError("The sanctions oracle answered something that isn't a bool.");
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(a, { at: Date.now(), listed });
    return listed ? "listed" : "clear";
  } catch (e) {
    console.warn("gloam_screen_oracle_unavailable", JSON.stringify({ error: e instanceof Error ? e.name : "error" }));
    return "unavailable";
  }
}

/** True when the oracle names any of the 0x addresses. Unreadable counts as not named (see the failure policy above). */
export async function anyListedByOracle(addresses: readonly string[]): Promise<boolean> {
  const answers = await Promise.all(addresses.map((a) => readSanctionsOracle(a)));
  return answers.includes("listed");
}
