/**
 * Cash out to another chain in one step, through Relay, the way gloam.trade
 * does it (web lib/cashOutCrossChain).
 *
 * The vault pays a one-time Relay "strict" deposit address instead of a
 * wallet, and Relay delivers a stablecoin on the chain the person picked
 * (USDG on Robinhood Chain out as USDC on Solana, say). It is an ordinary
 * unshield whose recipient is that deposit address. Relay binds the address
 * to one order: the exact amount, the recipient on the other chain and a
 * refund address on this chain (the person's own wallet). Paid exactly, the
 * order fills at or above its minimum; otherwise Relay refunds on this chain.
 *
 * The unshield proof binds the recipient and the amount, so both are fixed
 * before the proof: the address from the quote, and the note's amount less the
 * vault's fee. gloam.trade's quote service asks Relay for exactly that net
 * amount and refuses an answer that differs; crossChainProblem checks the same
 * again on the phone, before the proof and against the plan it made.
 *
 * X Layer is a destination on the web; it is left out here until the app has
 * its logo.
 */
import { isAddress, parseUnits, zeroAddress } from 'viem';

import { GLOAM_ORIGIN } from './config';

/** Relay's id for Solana. */
export const SOLANA_RELAY_ID = 792703809;

/** An order whose own deadline is closer than this is refused: the cash out has to be proven and land first. */
export const XCHAIN_DEADLINE_MARGIN_SEC = 6 * 60 * 60;

/** The dollar bounds on what reaches Relay, the same as a bridge in on the web (lib/bridge BRIDGE_MIN_USD, BRIDGE_MAX_USD). */
const MIN_USD = 1;
const MAX_USD = 25_000;

export type CrossChainKind = 'evm' | 'svm';

export type CrossChainDestination = {
  /** Stable id, shared with the web and its quote service: "base-usdc". */
  id: string;
  /** Relay's chain id. */
  chainId: number;
  chain: string;
  kind: CrossChainKind;
  token: { symbol: string; address: string; decimals: number };
  logo: number;
};

const BASE = require('../../assets/chains/base.png');
const ETHEREUM = require('../../assets/chains/ethereum.png');
const ARBITRUM = require('../../assets/chains/arbitrum.png');
const SOLANA = require('../../assets/chains/solana.png');
const BNB = require('../../assets/chains/bnb.png');

/** Where a cash out can land instead of its own chain (web CROSS_CHAIN_DESTINATIONS, less X Layer). */
export const CROSS_CHAIN_DESTINATIONS: readonly CrossChainDestination[] = [
  { id: 'solana-usdc', chainId: SOLANA_RELAY_ID, chain: 'Solana', kind: 'svm', token: { symbol: 'USDC', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 }, logo: SOLANA },
  { id: 'base-usdc', chainId: 8453, chain: 'Base', kind: 'evm', token: { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 }, logo: BASE },
  { id: 'ethereum-usdc', chainId: 1, chain: 'Ethereum', kind: 'evm', token: { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 }, logo: ETHEREUM },
  { id: 'arbitrum-usdc', chainId: 42161, chain: 'Arbitrum', kind: 'evm', token: { symbol: 'USDC', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6 }, logo: ARBITRUM },
  // BNB Chain: both stablecoins have 18 decimals there.
  { id: 'bnb-usdt', chainId: 56, chain: 'BNB Chain', kind: 'evm', token: { symbol: 'USDT', address: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 }, logo: BNB },
  { id: 'bnb-usdc', chainId: 56, chain: 'BNB Chain', kind: 'evm', token: { symbol: 'USDC', address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', decimals: 18 }, logo: BNB },
];

type Source = { symbol: string; address: string; decimals: number };

/** The vault assets that can leave to another chain, by chain id, with gloam.trade's key for that network (web CROSS_CHAIN_SOURCES). */
const CROSS_CHAIN_SOURCES: Readonly<Record<number, { key: string; tokens: readonly Source[] }>> = {
  4663: { key: 'robinhood-mainnet', tokens: [{ symbol: 'USDG', address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', decimals: 6 }] },
  8453: {
    key: 'base-mainnet',
    tokens: [
      { symbol: 'USDC', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6 },
      { symbol: 'USDT', address: '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2', decimals: 6 },
    ],
  },
  1: {
    key: 'ethereum-mainnet',
    tokens: [
      { symbol: 'USDC', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6 },
      { symbol: 'USDT', address: '0xdac17f958d2ee523a2206206994597c13d831ec7', decimals: 6 },
      { symbol: 'USDG', address: '0xe343167631d89b6ffc58b88d6b7fb0228795491d', decimals: 6 },
      { symbol: 'PYUSD', address: '0x6c3ea9036406852006290770bedfcaba0e23a0e8', decimals: 6 },
    ],
  },
  56: {
    key: 'bnb-mainnet',
    tokens: [
      { symbol: 'USDT', address: '0x55d398326f99059ff775485246999027b3197955', decimals: 18 },
      { symbol: 'USDC', address: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', decimals: 18 },
    ],
  },
};

/** The asset as a cross-chain source on this chain, or null when it can't leave this way. */
export function crossChainSource(chainId: number, asset: string): (Source & { networkKey: string }) | null {
  const at = CROSS_CHAIN_SOURCES[chainId];
  const t = at?.tokens.find((x) => x.address === asset.toLowerCase());
  return at && t ? { ...t, networkKey: at.key } : null;
}

/** Where this asset can land from this chain: every destination on another chain, or none. */
export function crossChainDestinations(chainId: number, asset: string): CrossChainDestination[] {
  if (!crossChainSource(chainId, asset)) return [];
  return CROSS_CHAIN_DESTINATIONS.filter((d) => d.chainId !== chainId);
}

export function crossChainDestination(id: string | null | undefined): CrossChainDestination | null {
  return CROSS_CHAIN_DESTINATIONS.find((d) => d.id === id) ?? null;
}

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const looksSolana = (v: string) => SOLANA_ADDRESS.test(v.trim());

/** An address that can receive on the destination chain: a 0x wallet (not zero, not the token itself), or a Solana address. */
export function validCrossChainRecipient(dest: Pick<CrossChainDestination, 'kind' | 'token'>, v: string): boolean {
  if (dest.kind === 'svm') return SOLANA_ADDRESS.test(v);
  return isAddress(v) && v.toLowerCase() !== zeroAddress && v.toLowerCase() !== dest.token.address.toLowerCase();
}

/** What the vault pays out of `gross` at `bps`: the same floor(amount * bps / 10_000) fee as the vault. */
export function cashOutNet(gross: bigint, bps: number): bigint {
  const fee = Number.isInteger(bps) && bps > 0 ? (gross * BigInt(bps)) / 10_000n : 0n;
  return gross - fee;
}

/** Compared in raw units, never as a float: in 18 decimals a wei under a dollar reads as 1.0 once it is a Number. */
export function crossChainAmountProblem(amount: bigint, decimals: number): string | null {
  if (amount < parseUnits(String(MIN_USD), decimals) || amount > parseUnits(String(MAX_USD), decimals)) {
    return `Cash out $${MIN_USD} to $${MAX_USD.toLocaleString('en-US')} to another chain at a time.`;
  }
  return null;
}

/** A quote for a cash out to another chain, as gloam.trade's quote service returns it (web CrossChainQuote). */
export type CrossChainQuote = {
  requestId: string;
  /** The one-time strict Relay address the vault pays. The proof is made for it. */
  depositAddress: string;
  sourceChainId: number;
  sourceChain: string;
  asset: string;
  sourceSymbol: string;
  /** What reaches the deposit address, in the asset's raw units: the cash out less the vault's fee. */
  amountIn: string;
  sendUsd: number | null;
  destination: { id: string; chainId: number; chain: string; symbol: string; logo: string; decimals: number };
  recipient: string;
  /** Where Relay sends a refund on the vault's chain. */
  refundTo: string;
  receive: { amount: string; minimum: string; amountRaw: string; minimumRaw: string };
  /** Relay's own fee, in dollars. */
  feeUsd: number;
  timeSec: number;
  /** When the order stops, in Unix seconds. */
  deadline: number;
  at: number;
};

const sameAddress = (kind: CrossChainKind, a: unknown, b: string) => typeof a === 'string' && (kind === 'svm' ? a === b : a.toLowerCase() === b.toLowerCase());

/**
 * Why this quote must not be used for this cash out, or null when it fits
 * (web crossChainProblem): the vault pays `to` the cash out's `gross` less the
 * fee at `feeBps`, so `to` must be the quote's deposit address and that net
 * exactly the quote's amount, of the same asset on the same chain, for the
 * recipient and refund address asked for.
 */
export function crossChainProblem(
  q: CrossChainQuote,
  c: { chainId: number; asset: string; gross: bigint; feeBps: number; to: string; destinationId: string; recipient: string; refundTo: string },
  now = Date.now(),
): string | null {
  const stale = 'The price for the other chain changed. Check it and try again.';
  const kind: CrossChainKind = q.destination.chainId === SOLANA_RELAY_ID ? 'svm' : 'evm';
  if (q.sourceChainId !== c.chainId || q.asset.toLowerCase() !== c.asset.toLowerCase()) return stale;
  if (q.destination.id !== c.destinationId) return stale;
  if (!isAddress(q.depositAddress) || q.depositAddress.toLowerCase() !== c.to.toLowerCase()) {
    return "This cash out isn't going to the right address. Nothing was sent. Try again.";
  }
  if (cashOutNet(c.gross, c.feeBps).toString() !== q.amountIn) {
    return 'The amount no longer matches the price for the other chain. Nothing was sent. Try again.';
  }
  if (!sameAddress(kind, q.recipient, c.recipient)) return stale;
  if (q.refundTo.toLowerCase() !== c.refundTo.toLowerCase()) return stale;
  if (q.deadline * 1000 < now + XCHAIN_DEADLINE_MARGIN_SEC * 1000) return stale;
  return null;
}

/** Ask gloam.trade for a price and a deposit address. It screens the recipient and the refund wallet, and checks Relay's answer. */
export async function requestCrossChainQuote(p: { networkKey: string; asset: string; amount: bigint; destination: string; recipient: string; refundTo: string }): Promise<CrossChainQuote> {
  let res: Response;
  try {
    res = await fetch(`${GLOAM_ORIGIN}/api/cashout/cross-chain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ network: p.networkKey, asset: p.asset, amount: p.amount.toString(), destination: p.destination, recipient: p.recipient, refundTo: p.refundTo }),
    });
  } catch {
    throw new Error("Couldn't get a price for the other chain. Check your connection and try again.");
  }
  const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: CrossChainQuote; error?: { message?: string } } | null;
  if (!res.ok || !json?.ok || !json.data) throw new Error(json?.error?.message ?? "Couldn't price the move to the other chain right now. Try again.");
  return json.data;
}
