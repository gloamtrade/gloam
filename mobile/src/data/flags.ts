/**
 * The real-money switches, on their own with no app imports, so the money
 * layer's selftests can read them in Node.
 */

/**
 * Balances, payments, addresses and links are still sample data. Flip this
 * when the app reads and moves money through the Gloam SDK.
 */
export const MONEY_LIVE = false;

/**
 * With real money on, whether the app may send anything that moves money or
 * writes the backup: a deposit, a payment, a cash out. Off, every step is
 * built and checked against the network (proofs made, calls simulated) and
 * stops before it would send. Turned on only for Duke's own mainnet test.
 */
export const MONEY_SEND_LIVE = false;
