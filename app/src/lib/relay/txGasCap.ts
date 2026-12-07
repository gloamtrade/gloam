/**
 * The most gas one transaction may ask for, per chain. A node refuses a
 * transaction whose gas limit is above its chain's cap, whatever it would use.
 * Read on chain 7 and 8 Dec 2026 with eth_estimateGas on a contract creation that
 * burns a set amount of gas:
 *
 *   Ethereum, Base, BNB Chain, Arc, Base Sepolia, Ethereum Sepolia: 16,777,216 (EIP-7825, 2^24)
 *   Tempo and Tempo Moderato: 30,000,000
 *   Robinhood Chain, its testnet and Elysium (Arbitrum Orbit): 32,000,000
 *
 * A chain not listed gets 2^24, the lowest. Post-quantum proof checks cost
 * millions of gas, so on the 2^24 chains a padded estimate can pass the cap
 * while the estimate itself fits: the limit is then the cap. An estimate above
 * the cap can never land, so the relay refuses it before anything is sent.
 */

export const EIP7825_TX_GAS_CAP = 16_777_216n;

/** The relay's own ceiling for one send, under every chain's cap (Tempo prices storage its own way). */
export const RELAY_GAS_CEILING = 25_000_000n;

const TX_GAS_CAP: Readonly<Record<number, bigint>> = {
  1: EIP7825_TX_GAS_CAP,
  8453: EIP7825_TX_GAS_CAP,
  56: EIP7825_TX_GAS_CAP,
  5042: EIP7825_TX_GAS_CAP,
  84532: EIP7825_TX_GAS_CAP,
  11155111: EIP7825_TX_GAS_CAP,
  4217: 30_000_000n,
  42431: 30_000_000n,
  4663: 32_000_000n,
  46630: 32_000_000n,
  99901: 32_000_000n,
  99801: 32_000_000n,
};

/** The chain's own per-transaction gas cap. */
export function chainTxGasCap(chainId: number): bigint {
  return TX_GAS_CAP[chainId] ?? EIP7825_TX_GAS_CAP;
}

/** The highest gas limit the relay puts on a send on this chain. */
export function txGasCap(chainId: number): bigint {
  const cap = chainTxGasCap(chainId);
  return cap < RELAY_GAS_CEILING ? cap : RELAY_GAS_CEILING;
}

/** Whether a send estimated at `est` can land on this chain at all. */
export function fitsTxGasCap(chainId: number, est: bigint): boolean {
  return est <= txGasCap(chainId);
}

/** The gas limit for a send estimated at `est`: 30% over, never above the chain's cap. */
export function padGasFor(chainId: number, est: bigint): bigint {
  const padded = (est * 13n) / 10n;
  const cap = txGasCap(chainId);
  return padded > cap ? cap : padded;
}

export const GAS_OVER_CAP_MESSAGE = "This needs more gas than one transaction on this network can use.";
