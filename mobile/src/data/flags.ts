/**
 * The real-money switches, on their own with no app imports, so the money
 * layer's selftests can read them in Node.
 */

/**
 * Real balances, history, receiving and (checked, not sent) moves, instead of
 * the sample. Set at build time: EXPO_PUBLIC_MONEY_LIVE=1. Off by default, so
 * every build is the sample unless it was made on purpose.
 */
export const MONEY_LIVE = process.env.EXPO_PUBLIC_MONEY_LIVE === '1';

/**
 * With real money on, whether the app may send anything that moves money or
 * writes the backup: a deposit, a payment, a cash out. Off, every step is
 * built and checked against the network (proofs made, calls simulated) and
 * stops before it would send. On in the store build (eas.json, production
 * profile) and in updates to its channel (scripts/publish-update.sh):
 * EXPO_PUBLIC_MONEY_SEND_LIVE=1, and only together with MONEY_LIVE.
 */
export const MONEY_SEND_LIVE = MONEY_LIVE && process.env.EXPO_PUBLIC_MONEY_SEND_LIVE === '1';

/**
 * The tools Duke keeps on the web for now (12-01: the phone does the basic
 * privacy functions only): private swaps and proofs of funds. Built and tested
 * here, shown only in a build made with EXPO_PUBLIC_WEB_TOOLS=1.
 */
export const WEB_TOOLS = process.env.EXPO_PUBLIC_WEB_TOOLS === '1';

/**
 * Add > From another chain takes stablecoins only (12-03, Duke). Bringing in
 * BTC, SOL or ETH turns one asset into another inside the app, which Apple
 * reads as an exchange (guideline 3.1.5(iii)); dollars in, dollars out is a
 * transfer. A chain with no stablecoin (Bitcoin) drops out of the list.
 * EXPO_PUBLIC_ANY_COIN_IN=1 brings every coin back, for a test build.
 */
export const STABLES_ONLY = process.env.EXPO_PUBLIC_ANY_COIN_IN !== '1';
