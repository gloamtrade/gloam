/**
 * Launching a token on Montra, or buying one, from a private balance on Elysium
 * (contracts/src/GloamMontraLauncher.sol). One note in the Elysium vault pays Montra
 * in one relayed transaction: Montra records the shared launcher as the token's
 * creator, and the first buy (or the tokens bought) and what the note held beyond
 * it go to a fresh address the person picked. The launch, its first buy and that
 * address are public, as on any launch; the wallet behind the note is not.
 *
 * The note's unshield proof names a per-action escrow as `to`, derived from the
 * note, every field of the launch or the buy, a refund note, a one-time exit key and
 * a deadline, so nobody who copies the proof can change any of them (the pattern of
 * private swaps, lib/vaultSwap).
 *
 * Shared by the app and the relay server: no browser-only imports here.
 */
import {
  concatHex,
  encodeAbiParameters,
  getContractAddress,
  keccak256,
  toHex,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { SWAP_ESCROW2_INIT_CODE, refundAmountFor } from "./vaultSwap";

/**
 * The launcher on Elysium mainnet. Null until it is deployed (contracts/script/
 * DeployGloamMontraLauncher.s.sol): private launches and buys stay off until then.
 */
export const MONTRA_LAUNCHER_ADDRESS: Address | null = null;

/** Elysium mainnet, the only chain Montra runs on. */
export const MONTRA_CHAIN_ID = 99901;
/** Montra's registry. Everything else is read from it (lib/montra montraContracts). */
export const MONTRA_REGISTRY: Address = "0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7";
/** Montra's LaunchFactory proxy: the launcher pins it at deploy, and refuses to launch once the registry names another. */
export const MONTRA_FACTORY: Address = "0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15";
/** Montra's public API (read-only, no key): the launch menu, and where a launch's image and metadata are stored. */
export const MONTRA_API = "https://api.montramarkets.xyz";
/** A token's page on Montra. */
export const montraTokenUrl = (token: Address) => `https://montramarkets.xyz/token/${token.toLowerCase()}`;

/** Native HYPE, as the vault and Montra name it. */
export const MONTRA_NATIVE: Address = zeroAddress;
/** Montra's fee route that pays a token's holders instead of one wallet. */
export const MONTRA_HOLDERS: Address = "0x0000000000000000000000000000000000000001";

/** How long a private launch or buy may take to land, in seconds, from when it is proved. */
export const MONTRA_DEADLINE_SECONDS = 20 * 60;

// ------------------------------------------------------------------ the launch

export type MontraSocials = { telegram: string; twitter: string; discord: string; website: string; extra: string };

/** Montra's LaunchParams, field for field (the factory's ABI). */
export type MontraLaunchParams = {
  name: string;
  symbol: string;
  metadataURI: string;
  profile: { logo: string; description: string; socials: MontraSocials };
  configId: bigint;
  supply: bigint;
  salt: Hex;
  feeRecipients: readonly Address[];
  feeShares: readonly number[];
  firstBuyAmount: bigint;
  firstBuyMinOut: bigint;
  permit: { deadline: bigint; v: number; r: Hex; s: Hex };
};

const SOCIALS = [
  { name: "telegram", type: "string" },
  { name: "twitter", type: "string" },
  { name: "discord", type: "string" },
  { name: "website", type: "string" },
  { name: "extra", type: "string" },
] as const;
const PROFILE = [
  { name: "logo", type: "string" },
  { name: "description", type: "string" },
  { name: "socials", type: "tuple", components: SOCIALS },
] as const;
const PERMIT = [
  { name: "deadline", type: "uint256" },
  { name: "v", type: "uint8" },
  { name: "r", type: "bytes32" },
  { name: "s", type: "bytes32" },
] as const;
export const LAUNCH_PARAMS = [
  { name: "name", type: "string" },
  { name: "symbol", type: "string" },
  { name: "metadataURI", type: "string" },
  { name: "profile", type: "tuple", components: PROFILE },
  { name: "configId", type: "uint256" },
  { name: "supply", type: "uint256" },
  { name: "salt", type: "bytes32" },
  { name: "feeRecipients", type: "address[]" },
  { name: "feeShares", type: "uint16[]" },
  { name: "firstBuyAmount", type: "uint256" },
  { name: "firstBuyMinOut", type: "uint256" },
  { name: "permit", type: "tuple", components: PERMIT },
] as const;

/** The empty permit the launcher requires (it pays from what the note brought, never by permit). */
export const NO_PERMIT = { deadline: 0n, v: 0, r: zeroHash, s: zeroHash } as const;
export const NO_SOCIALS: MontraSocials = { telegram: "", twitter: "", discord: "", website: "", extra: "" };

// ---------------------------------------------------------------------- a buy

/** Uniswap v4's pool key, as Montra's router takes it. */
export type MontraPoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };

/** A private buy (GloamMontraLauncher.Buy). */
export type MontraBuy = {
  key: MontraPoolKey;
  zeroForOne: boolean;
  minAmountOut: bigint;
  to: Address;
  /** HYPE left at `to` for gas, out of a native note. Zero for an ERC-20 note. */
  keep: bigint;
  /** Montra's router when the buy was made. */
  router: Address;
};

const POOL_KEY = [
  { name: "currency0", type: "address" },
  { name: "currency1", type: "address" },
  { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" },
  { name: "hooks", type: "address" },
] as const;
const BUY = [
  { name: "key", type: "tuple", components: POOL_KEY },
  { name: "zeroForOne", type: "bool" },
  { name: "minAmountOut", type: "uint128" },
  { name: "to", type: "address" },
  { name: "keep", type: "uint256" },
  { name: "router", type: "address" },
] as const;

// ------------------------------------------------------------- what binds it

const LAUNCH_DOMAIN = keccak256(toHex("gloam.montra.launch.v1"));
const BUY_DOMAIN = keccak256(toHex("gloam.montra.buy.v1"));
const EXIT_DOMAIN = keccak256(toHex("gloam.montra.exit.v1"));

/** GloamMontraLauncher.launchHash: every field Montra gets, and where its first buy goes. */
export function montraLaunchHash(p: MontraLaunchParams, to: Address): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "tuple", components: LAUNCH_PARAMS }, { type: "address" }],
      [LAUNCH_DOMAIN, { ...p, feeRecipients: [...p.feeRecipients], feeShares: [...p.feeShares] }, to]
    )
  );
}

/** GloamMontraLauncher.buyHash. */
export function montraBuyHash(b: MontraBuy): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "tuple", components: BUY }], [BUY_DOMAIN, b]));
}

/** What a launch's or a buy's escrow address is derived from (GloamMontraLauncher.EscrowKey). */
export type MontraEscrowKey = {
  nullifier: Hex;
  amount: bigint;
  actionHash: Hex;
  refundCommitment: Hex;
  refundAmount: bigint;
  exitKey: Address;
  deadline: bigint;
};

export const ESCROW_KEY = [
  { name: "nullifier", type: "bytes32" },
  { name: "amount", type: "uint256" },
  { name: "actionHash", type: "bytes32" },
  { name: "refundCommitment", type: "bytes32" },
  { name: "refundAmount", type: "uint256" },
  { name: "exitKey", type: "address" },
  { name: "deadline", type: "uint256" },
] as const;

/**
 * The address a launch's or a buy's unshield proof must name as `to`: CREATE2 from
 * the launcher, salt keccak256(abi.encode(key)), SwapEscrow2 holding the note's asset.
 */
export function montraEscrowAddress(launcher: Address, asset: Address, key: MontraEscrowKey): Address {
  const salt = keccak256(encodeAbiParameters([{ type: "tuple", components: ESCROW_KEY }], [key]));
  const bytecode = concatHex([SWAP_ESCROW2_INIT_CODE, encodeAbiParameters([{ type: "address" }], [asset])]);
  return getContractAddress({ opcode: "CREATE2", from: launcher, salt, bytecode });
}

/** GloamMontraLauncher.exitDigest: this escrow's money, on this chain and launcher, to `to`. */
export function montraExitDigest(chainId: number, launcher: Address, escrow: Address, to: Address): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "address" }],
      [EXIT_DOMAIN, BigInt(chainId), launcher, escrow, to]
    )
  );
}

/**
 * A launch's or a buy's one-time exit key, from its refund note's secret, the way a
 * private swap's is (lib/vaultSwap exitAccount) under a name of its own. Whoever can
 * spend the refund note can exit, and the secret never leaves this browser.
 */
export function montraExitAccount(refundSecret: Hex) {
  return privateKeyToAccount(keccak256(concatHex([toHex("gloam.montra.exit-key.v1"), refundSecret])));
}

/** The refund note a launch or a buy makes in advance: the note less the vault's highest possible fee (1%). */
export function montraRefundAmount(amount: bigint): bigint {
  return refundAmountFor(amount);
}

// ------------------------------------------------------------------- the ABI

const SPEND = [
  { name: "proof", type: "bytes" },
  { name: "root", type: "bytes32" },
  { name: "nullifier", type: "bytes32" },
  { name: "asset", type: "address" },
  { name: "amount", type: "uint256" },
] as const;
const REFUND = [
  { name: "proof", type: "bytes" },
  { name: "commitment", type: "bytes32" },
  { name: "amount", type: "uint256" },
] as const;

export const montraLauncherAbi = [
  {
    type: "function",
    name: "escrowFor",
    stateMutability: "view",
    inputs: [
      { name: "asset", type: "address" },
      { name: "k", type: "tuple", components: ESCROW_KEY },
    ],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "launchHash",
    stateMutability: "pure",
    inputs: [
      { name: "p", type: "tuple", components: LAUNCH_PARAMS },
      { name: "to", type: "address" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "buyHash",
    stateMutability: "pure",
    inputs: [{ name: "b", type: "tuple", components: BUY }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "launch",
    stateMutability: "nonpayable",
    inputs: [
      { name: "s", type: "tuple", components: SPEND },
      { name: "p", type: "tuple", components: LAUNCH_PARAMS },
      { name: "to", type: "address" },
      { name: "r", type: "tuple", components: REFUND },
      { name: "exitKey", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "token", type: "address" }],
  },
  {
    type: "function",
    name: "buy",
    stateMutability: "nonpayable",
    inputs: [
      { name: "s", type: "tuple", components: SPEND },
      { name: "b", type: "tuple", components: BUY },
      { name: "r", type: "tuple", components: REFUND },
      { name: "exitKey", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "amountOut", type: "uint256" }],
  },
  {
    type: "function",
    name: "exit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "k", type: "tuple", components: ESCROW_KEY },
      { name: "to", type: "address" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [{ name: "amount", type: "uint256" }],
  },
  {
    type: "event",
    name: "PrivateLaunch",
    inputs: [
      { name: "nullifier", type: "bytes32", indexed: true },
      { name: "token", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "poolId", type: "bytes32", indexed: false },
      { name: "firstBuyAmount", type: "uint256", indexed: false },
      { name: "tokensOut", type: "uint256", indexed: false },
      { name: "leftover", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "PrivateBuy",
    inputs: [
      { name: "nullifier", type: "bytes32", indexed: true },
      { name: "tokenOut", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "assetIn", type: "address", indexed: false },
      { name: "amountIn", type: "uint256", indexed: false },
      { name: "amountOut", type: "uint256", indexed: false },
      { name: "kept", type: "uint256", indexed: false },
    ],
  },
  { type: "error", name: "ZeroAddress", inputs: [] },
  { type: "error", name: "NotAContract", inputs: [] },
  { type: "error", name: "BadRecipient", inputs: [] },
  { type: "error", name: "BadFeeRoute", inputs: [] },
  { type: "error", name: "PermitNotAllowed", inputs: [] },
  { type: "error", name: "WrongAsset", inputs: [] },
  { type: "error", name: "LaunchFeeNeedsHype", inputs: [] },
  { type: "error", name: "MontraMoved", inputs: [] },
  { type: "error", name: "UnknownPool", inputs: [] },
  { type: "error", name: "BadKeep", inputs: [] },
  { type: "error", name: "AmountTooLarge", inputs: [] },
  {
    type: "error",
    name: "ShortInput",
    inputs: [
      { name: "needed", type: "uint256" },
      { name: "available", type: "uint256" },
    ],
  },
  { type: "error", name: "BadRefund", inputs: [] },
  { type: "error", name: "BadExit", inputs: [] },
  { type: "error", name: "EscrowUsed", inputs: [] },
  { type: "error", name: "EscrowFailed", inputs: [] },
  { type: "error", name: "Expired", inputs: [] },
  { type: "error", name: "Reentrancy", inputs: [] },
  { type: "error", name: "TokenCallFailed", inputs: [] },
  { type: "error", name: "NativeRefused", inputs: [] },
  { type: "error", name: "NativeSendFailed", inputs: [] },
  // Montra's own, raised through the launcher
  { type: "error", name: "ConfigDisabled", inputs: [] },
  { type: "error", name: "EmptyString", inputs: [] },
  { type: "error", name: "FirstBuySlippage", inputs: [] },
  { type: "error", name: "InvalidConfigId", inputs: [] },
  { type: "error", name: "InvalidFeeRecipient", inputs: [] },
  { type: "error", name: "InvalidFeeRoute", inputs: [] },
  { type: "error", name: "LaunchesPaused", inputs: [] },
  { type: "error", name: "QuoteNotEnabled", inputs: [] },
  { type: "error", name: "SupplyOutOfRange", inputs: [] },
  { type: "error", name: "SupplyNotWholeCoins", inputs: [] },
] as const;

export type MontraSpend = { proof: Hex; root: Hex; nullifier: Hex; asset: Address; amount: bigint };
export type MontraRefund = { proof: Hex; commitment: Hex; amount: bigint };

/** The escrow key of a launch or a buy. */
export function montraEscrowKey(
  s: Pick<MontraSpend, "nullifier" | "amount">,
  actionHash: Hex,
  r: Pick<MontraRefund, "commitment" | "amount">,
  exitKey: Address,
  deadline: bigint
): MontraEscrowKey {
  return { nullifier: s.nullifier, amount: s.amount, actionHash, refundCommitment: r.commitment, refundAmount: r.amount, exitKey, deadline };
}

// ------------------------------------------------------- the launch's checks

/** Plain checks of a launch, the same in the app and the relay. Null when it is fine. */
export function montraLaunchProblem(p: MontraLaunchParams, to: Address): string | null {
  if (!p.name.trim() || p.name.length > 48) return "Give it a name, up to 48 characters.";
  if (!p.symbol.trim() || p.symbol.length > 12) return "Give it a ticker, up to 12 characters.";
  if (p.metadataURI.length > 300 || p.profile.logo.length > 300) return "That image link is too long.";
  if (p.profile.description.length > 500) return "Keep the description under 500 characters.";
  const s = p.profile.socials;
  if ([s.telegram, s.twitter, s.discord, s.website, s.extra].some((v) => v.length > 200)) return "A link is too long.";
  const n = p.feeRecipients.length;
  if (n < 1 || n > 4 || p.feeShares.length !== n) return "Name who gets the creator fees.";
  if (p.feeShares.reduce((a, b) => a + b, 0) !== 10_000) return "The creator fee shares must add up to 100%.";
  if (p.feeRecipients.some((a) => BigInt(a) === 0n)) return "Name who gets the creator fees.";
  if (p.permit.deadline !== 0n || p.permit.v !== 0 || p.permit.r !== zeroHash || p.permit.s !== zeroHash) return "A private launch takes no permit.";
  if (p.supply !== 0n) return "A private launch uses the row's own supply.";
  if (BigInt(to) <= 1n) return "Paste the fresh wallet's address.";
  return null;
}

// ------------------------------------------------------------ refunds kept

/** A launch or a buy, as a refund note keeps it (amounts as decimal strings: the note store is JSON). */
export type MontraLaunchJson = {
  name: string;
  symbol: string;
  metadataURI: string;
  profile: { logo: string; description: string; socials: MontraSocials };
  configId: string;
  salt: Hex;
  feeRecipients: Address[];
  feeShares: number[];
  firstBuyAmount: string;
  firstBuyMinOut: string;
  to: Address;
};
export type MontraBuyJson = {
  key: MontraPoolKey;
  zeroForOne: boolean;
  minAmountOut: string;
  to: Address;
  keep: string;
  router: Address;
};

/**
 * On a private launch's or buy's refund note (lib/montraRun): what sending it again
 * for the launcher's refunding branch needs, if someone sends the note's unshield on
 * its own. The spent note's nullifier is the refund note's `sweptFrom`, the refund is
 * the note itself, and the exit key is the refund note's (montraExitAccount).
 */
export type MontraRefundInfo = {
  launcher: Address;
  /** The note's asset, address(0) for HYPE. */
  asset: Address;
  /** The spent note's amount, a decimal string. */
  amount: string;
  exitKey: Address;
  /** Seconds, a decimal string. */
  deadline: string;
  launch?: MontraLaunchJson;
  buy?: MontraBuyJson;
  /** The relay's send, once it answered: a sync reads how it ended if this tab never heard. */
  sent?: { hash: Hex; at: number };
};

export function launchToJson(p: MontraLaunchParams, to: Address): MontraLaunchJson {
  return {
    name: p.name,
    symbol: p.symbol,
    metadataURI: p.metadataURI,
    profile: { logo: p.profile.logo, description: p.profile.description, socials: { ...p.profile.socials } },
    configId: p.configId.toString(),
    salt: p.salt,
    feeRecipients: [...p.feeRecipients],
    feeShares: [...p.feeShares],
    firstBuyAmount: p.firstBuyAmount.toString(),
    firstBuyMinOut: p.firstBuyMinOut.toString(),
    to,
  };
}

export function launchFromJson(j: MontraLaunchJson): { p: MontraLaunchParams; to: Address } {
  return {
    p: {
      name: j.name,
      symbol: j.symbol,
      metadataURI: j.metadataURI,
      profile: { logo: j.profile.logo, description: j.profile.description, socials: { ...j.profile.socials } },
      configId: BigInt(j.configId),
      supply: 0n,
      salt: j.salt,
      feeRecipients: [...j.feeRecipients],
      feeShares: [...j.feeShares],
      firstBuyAmount: BigInt(j.firstBuyAmount),
      firstBuyMinOut: BigInt(j.firstBuyMinOut),
      permit: { ...NO_PERMIT },
    },
    to: j.to,
  };
}

export function buyToJson(b: MontraBuy): MontraBuyJson {
  return { key: { ...b.key }, zeroForOne: b.zeroForOne, minAmountOut: b.minAmountOut.toString(), to: b.to, keep: b.keep.toString(), router: b.router };
}

export function buyFromJson(j: MontraBuyJson): MontraBuy {
  return { key: { ...j.key }, zeroForOne: j.zeroForOne, minAmountOut: BigInt(j.minAmountOut), to: j.to, keep: BigInt(j.keep), router: j.router };
}

/** The action hash a refund note's launch or buy carries. */
export function montraInfoActionHash(info: MontraRefundInfo): Hex {
  if (info.launch) {
    const { p, to } = launchFromJson(info.launch);
    return montraLaunchHash(p, to);
  }
  if (info.buy) return montraBuyHash(buyFromJson(info.buy));
  throw new Error("This refund names no launch and no buy.");
}

/** The escrow key a refund note's money waits under. */
export function montraRefundEscrowKey(info: MontraRefundInfo, nullifier: Hex, refundCommitment: Hex, refundAmount: bigint): MontraEscrowKey {
  return montraEscrowKey(
    { nullifier, amount: BigInt(info.amount) },
    montraInfoActionHash(info),
    { commitment: refundCommitment, amount: refundAmount },
    info.exitKey,
    BigInt(info.deadline)
  );
}

const balanceOfAbi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

/**
 * Does a launch's or a buy's money wait at its escrow, at `blockNumber`? Only the
 * launcher opens it, so money there means the note's unshield went out on its own:
 * true when it covers the refund note, "short" when there is some but less.
 */
export async function montraEscrowHolds(
  client: Pick<PublicClient, "readContract" | "getBalance">,
  info: MontraRefundInfo,
  nullifier: Hex,
  refundCommitment: Hex,
  refundAmount: bigint,
  blockNumber?: bigint
): Promise<boolean | "short"> {
  const escrow = montraEscrowAddress(info.launcher, info.asset, montraRefundEscrowKey(info, nullifier, refundCommitment, refundAmount));
  const at = blockNumber !== undefined ? { blockNumber } : {};
  const held =
    BigInt(info.asset) === 0n
      ? await client.getBalance({ address: escrow, ...at })
      : await client.readContract({ address: info.asset, abi: balanceOfAbi, functionName: "balanceOf", args: [escrow], ...at });
  if (held >= refundAmount) return true;
  return held > 0n ? "short" : false;
}

/** Whether a refund the vault won't take can leave by its exit: its money waiting, the vault refusing it. */
export function canExitMontra(note: { montra?: { exitKey?: Address }; sweptFrom?: unknown; sweepPending?: boolean; refundHeld?: "returning" | "blocked" }): boolean {
  return Boolean(note.montra?.exitKey && note.sweptFrom && note.sweepPending && note.refundHeld === "blocked");
}

// -------------------------------------------------------- Montra's own reads

const registryAbi = [
  { type: "function", name: "get", stateMutability: "view", inputs: [{ name: "key", type: "bytes32" }], outputs: [{ type: "address" }] },
  { type: "function", name: "isKnownHook", stateMutability: "view", inputs: [{ name: "hook", type: "address" }], outputs: [{ type: "bool" }] },
] as const;

const registryKey = (s: string): Hex => toHex(s, { size: 32 });

/** Montra's router and lens, as the registry names them now, and whether it still names the factory the launcher pins. */
export async function montraContracts(client: Pick<PublicClient, "readContract">): Promise<{ router: Address; lens: Address; factoryOk: boolean }> {
  const [router, lens, factory] = await Promise.all(
    ["router", "lens", "factory"].map((k) =>
      client.readContract({ address: MONTRA_REGISTRY, abi: registryAbi, functionName: "get", args: [registryKey(k)] })
    )
  );
  return { router: router!, lens: lens!, factoryOk: factory!.toLowerCase() === MONTRA_FACTORY.toLowerCase() };
}

export async function montraKnowsHook(client: Pick<PublicClient, "readContract">, hook: Address): Promise<boolean> {
  return client.readContract({ address: MONTRA_REGISTRY, abi: registryAbi, functionName: "isKnownHook", args: [hook] });
}

export const montraFactoryAbi = [
  {
    type: "function",
    name: "getConfig",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [
      {
        name: "cfg",
        type: "tuple",
        components: [
          { name: "moduleSetId", type: "uint256" },
          { name: "quote", type: "address" },
          { name: "baseSupply", type: "uint256" },
          { name: "tickSpacing", type: "int24" },
          { name: "startTick", type: "int24" },
          { name: "graduationTicks", type: "uint24" },
          { name: "lpLineTicks", type: "uint24" },
          { name: "totalFeePips", type: "uint24" },
          { name: "totalFeeMinPips", type: "uint24" },
          { name: "protocolFeePips", type: "uint24" },
          { name: "lpFeePips", type: "uint24" },
          { name: "earlyBuyFeeStartPips", type: "uint24" },
          { name: "earlyBuyFeeWindow", type: "uint32" },
          { name: "liquidityPolicy", type: "address" },
          { name: "liquiditySealed", type: "bool" },
          { name: "streamDuration", type: "uint32" },
          { name: "pushBountyBps", type: "uint16" },
          { name: "pushFloor", type: "uint128" },
          { name: "enabled", type: "bool" },
          { name: "exists", type: "bool" },
        ],
      },
    ],
  },
  { type: "function", name: "launchFee", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

/** One row of Montra's launch menu (its /api/config), as the launch screen offers it. */
export type MontraRow = {
  id: number;
  quote: Address;
  /** The pool's whole fee, in pips (10000 = 1%). */
  totalFeePips: number;
  /** The anti-snipe window in seconds, 0 for none. */
  earlyBuyFeeWindow: number;
  openingUsd: number | null;
};

/** The enabled rows paid in `quote`, read from Montra's menu. Anything malformed is left out. */
export function montraRowsFrom(config: unknown, quote: Address = MONTRA_NATIVE): MontraRow[] {
  const rows = (config as { configs?: unknown })?.configs;
  if (!Array.isArray(rows)) return [];
  const out: MontraRow[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    if (!r || r.enabled !== true || typeof r.quote !== "string" || r.quote.toLowerCase() !== quote.toLowerCase()) continue;
    if (!Number.isSafeInteger(r.id) || !Number.isSafeInteger(r.totalFeePips) || !Number.isSafeInteger(r.earlyBuyFeeWindow ?? 0)) continue;
    out.push({
      id: r.id as number,
      quote,
      totalFeePips: r.totalFeePips as number,
      earlyBuyFeeWindow: (r.earlyBuyFeeWindow as number | undefined) ?? 0,
      openingUsd: typeof r.openingUsd === "number" && Number.isFinite(r.openingUsd) ? r.openingUsd : null,
    });
  }
  return out;
}

/** The row for a fee tier and an anti-snipe window, the lowest id when several match. */
export function pickMontraRow(rows: readonly MontraRow[], totalFeePips: number, earlyBuyFeeWindow: number): MontraRow | null {
  return rows.filter((r) => r.totalFeePips === totalFeePips && r.earlyBuyFeeWindow === earlyBuyFeeWindow).sort((a, b) => a.id - b.id)[0] ?? null;
}

export const montraLensAbi = [
  {
    type: "function",
    name: "tokenView",
    stateMutability: "view",
    inputs: [{ name: "token", type: "address" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "key", type: "tuple", components: POOL_KEY },
          {
            name: "config",
            type: "tuple",
            components: [
              { name: "totalFeePips", type: "uint24" },
              { name: "lpFeePips", type: "uint24" },
              { name: "protocolFeePips", type: "uint24" },
              { name: "exists", type: "bool" },
              { name: "quoteIsCurrency0", type: "bool" },
              { name: "liquiditySealed", type: "bool" },
              { name: "seeded", type: "bool" },
              { name: "feeLocked", type: "bool" },
              { name: "earlyBuyFeeUntil", type: "uint40" },
              { name: "graduationTick", type: "int24" },
              { name: "lpLineTick", type: "int24" },
              { name: "stage", type: "uint8" },
              { name: "lpCrossedAt", type: "uint32" },
              { name: "lpHeldSeconds", type: "uint16" },
              { name: "totalFeeMinPips", type: "uint24" },
              { name: "totalFeeMaxPips", type: "uint24" },
              { name: "liquidityPolicy", type: "address" },
              { name: "seedTickLower", type: "int24" },
              { name: "seedTickUpper", type: "int24" },
              { name: "earlyBuyFeeStartPips", type: "uint24" },
              { name: "earlyBuyFeeWindow", type: "uint32" },
              { name: "seedLiquidity", type: "uint128" },
              { name: "recipient", type: "address" },
            ],
          },
          { name: "sqrtPriceX96", type: "uint160" },
          { name: "tick", type: "int24" },
          { name: "poolLpFee", type: "uint24" },
          { name: "activeLiquidity", type: "uint128" },
          { name: "totalFee", type: "uint24" },
          { name: "lpFee", type: "uint24" },
          { name: "protocolFee", type: "uint24" },
          { name: "creatorFee", type: "uint24" },
          { name: "effectiveTotalFee", type: "uint256" },
          { name: "buyFee", type: "uint24" },
          { name: "buyEffectiveTotalFee", type: "uint256" },
          { name: "coreProtocolFeeZeroForOne", type: "uint24" },
          { name: "coreProtocolFeeOneForZero", type: "uint24" },
          { name: "pendingCreator", type: "uint256" },
          { name: "tab", type: "uint256" },
          { name: "harvestableQuote", type: "uint256" },
          { name: "harvestableToken", type: "uint256" },
          { name: "pendingProtocol", type: "uint256" },
          { name: "graduationProgressBps", type: "uint256" },
          { name: "lpLineProgressBps", type: "uint256" },
          { name: "lpLineHeldSeconds", type: "uint256" },
          { name: "lpLineHoldSeconds", type: "uint256" },
        ],
      },
    ],
  },
] as const;

export const montraRouterAbi = [
  {
    type: "function",
    name: "quoteExactIn",
    stateMutability: "nonpayable",
    inputs: [
      { name: "key", type: "tuple", components: POOL_KEY },
      { name: "zeroForOne", type: "bool" },
      { name: "amountIn", type: "uint128" },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

/** A launch token's pool, ready to buy from: its key, which side buys, and the asset a buy spends. */
export type MontraPoolRead = {
  token: Address;
  key: MontraPoolKey;
  zeroForOne: boolean;
  quote: Address;
  /** What a buy pays all in now, in pips: above the pool's own fee inside an anti-snipe window. */
  buyFeePips: number;
  totalFeePips: number;
};

/** Reads a token's Montra pool through the lens and checks its hook against the registry. Null: not a Montra launch. */
export async function readMontraPool(client: Pick<PublicClient, "readContract">, lens: Address, token: Address): Promise<MontraPoolRead | null> {
  const view = await client.readContract({ address: lens, abi: montraLensAbi, functionName: "tokenView", args: [token] }).catch(() => null);
  if (!view || !view.config.exists) return null;
  if (!(await montraKnowsHook(client, view.key.hooks).catch(() => false))) return null;
  const quoteIsCurrency0 = view.config.quoteIsCurrency0;
  const quote = quoteIsCurrency0 ? view.key.currency0 : view.key.currency1;
  const tokenSide = quoteIsCurrency0 ? view.key.currency1 : view.key.currency0;
  if (tokenSide.toLowerCase() !== token.toLowerCase()) return null;
  return {
    token,
    key: view.key,
    zeroForOne: quoteIsCurrency0,
    quote,
    buyFeePips: Number(view.buyEffectiveTotalFee),
    totalFeePips: Number(view.effectiveTotalFee),
  };
}

// ------------------------------------------------------- reading it back in

/** The vault assets Montra pairs launches with: HYPE and KNTQ. */
export const MONTRA_VAULT_ASSETS: readonly Address[] = [MONTRA_NATIVE, "0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0"];

export const isMontraVaultAsset = (a: string) => MONTRA_VAULT_ASSETS.some((x) => x.toLowerCase() === a.toLowerCase());

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const B32 = /^0x[0-9a-fA-F]{64}$/;
const UINT = /^\d{1,78}$/;
const isAddr = (a: unknown): a is Address => typeof a === "string" && ADDR.test(a);
const str = (v: unknown, most: number): v is string => typeof v === "string" && v.length <= most;
const uint = (v: unknown): v is string => typeof v === "string" && UINT.test(v);

/** A launch as a request or a backup holds it, checked field by field, or undefined. */
export function montraLaunchJsonOf(v: unknown): MontraLaunchJson | undefined {
  const o = v as Partial<MontraLaunchJson> | null;
  if (!o || typeof o !== "object") return undefined;
  const pr = o.profile;
  const so = pr?.socials;
  if (!str(o.name, 48) || !str(o.symbol, 12) || !str(o.metadataURI, 300)) return undefined;
  if (!pr || !str(pr.logo, 300) || !str(pr.description, 500)) return undefined;
  if (!so || !str(so.telegram, 200) || !str(so.twitter, 200) || !str(so.discord, 200) || !str(so.website, 200) || !str(so.extra, 200)) {
    return undefined;
  }
  if (!uint(o.configId) || !uint(o.firstBuyAmount) || !uint(o.firstBuyMinOut)) return undefined;
  if (typeof o.salt !== "string" || !B32.test(o.salt) || !isAddr(o.to)) return undefined;
  if (!Array.isArray(o.feeRecipients) || !Array.isArray(o.feeShares)) return undefined;
  if (o.feeRecipients.length < 1 || o.feeRecipients.length > 4 || o.feeShares.length !== o.feeRecipients.length) return undefined;
  if (!o.feeRecipients.every(isAddr)) return undefined;
  if (!o.feeShares.every((x) => Number.isSafeInteger(x) && x >= 0 && x <= 10_000)) return undefined;
  return {
    name: o.name,
    symbol: o.symbol,
    metadataURI: o.metadataURI,
    profile: {
      logo: pr.logo,
      description: pr.description,
      socials: { telegram: so.telegram, twitter: so.twitter, discord: so.discord, website: so.website, extra: so.extra },
    },
    configId: o.configId,
    salt: o.salt,
    feeRecipients: [...o.feeRecipients],
    feeShares: [...o.feeShares],
    firstBuyAmount: o.firstBuyAmount,
    firstBuyMinOut: o.firstBuyMinOut,
    to: o.to,
  };
}

/** A buy as a request or a backup holds it, checked field by field, or undefined. */
export function montraBuyJsonOf(v: unknown): MontraBuyJson | undefined {
  const o = v as Partial<MontraBuyJson> | null;
  if (!o || typeof o !== "object") return undefined;
  const k = o.key;
  if (!k || !isAddr(k.currency0) || !isAddr(k.currency1) || !isAddr(k.hooks)) return undefined;
  if (!Number.isSafeInteger(k.fee) || k.fee < 0 || k.fee >= 2 ** 24) return undefined;
  if (!Number.isSafeInteger(k.tickSpacing) || k.tickSpacing <= 0 || k.tickSpacing >= 2 ** 23) return undefined;
  if (typeof o.zeroForOne !== "boolean" || !uint(o.minAmountOut) || BigInt(o.minAmountOut) >= 2n ** 128n) return undefined;
  if (!isAddr(o.to) || !uint(o.keep) || !isAddr(o.router)) return undefined;
  return {
    key: { currency0: k.currency0, currency1: k.currency1, fee: k.fee, tickSpacing: k.tickSpacing, hooks: k.hooks },
    zeroForOne: o.zeroForOne,
    minAmountOut: o.minAmountOut,
    to: o.to,
    keep: o.keep,
    router: o.router,
  };
}

/** A refund note's Montra details as a backup holds them, checked field by field, or undefined. */
export function montraInfoOf(v: unknown): MontraRefundInfo | undefined {
  const o = v as Partial<MontraRefundInfo> | null;
  if (!o || typeof o !== "object") return undefined;
  if (!isAddr(o.launcher) || !isAddr(o.asset) || !isAddr(o.exitKey) || !uint(o.amount) || !uint(o.deadline)) return undefined;
  if (!isMontraVaultAsset(o.asset)) return undefined;
  const launch = o.launch !== undefined ? montraLaunchJsonOf(o.launch) : undefined;
  const buy = o.buy !== undefined ? montraBuyJsonOf(o.buy) : undefined;
  // a field that is there but malformed refuses the whole thing, never reads as absent
  if ((o.launch !== undefined && !launch) || (o.buy !== undefined && !buy)) return undefined;
  if (Boolean(launch) === Boolean(buy)) return undefined;
  const sent =
    o.sent && typeof o.sent.hash === "string" && B32.test(o.sent.hash) && Number.isSafeInteger(o.sent.at) && o.sent.at > 0
      ? { hash: o.sent.hash, at: o.sent.at }
      : undefined;
  return {
    launcher: o.launcher,
    asset: o.asset,
    amount: o.amount,
    exitKey: o.exitKey,
    deadline: o.deadline,
    ...(launch ? { launch } : {}),
    ...(buy ? { buy } : {}),
    ...(sent ? { sent } : {}),
  };
}
