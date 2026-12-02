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
