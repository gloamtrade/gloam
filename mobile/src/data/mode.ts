import { TURNKEY_LIVE } from '@/auth/config';

/**
 * Balances, payments, addresses and links are still sample data. Flip this
 * when the app reads and moves money through the Gloam SDK.
 */
export const MONEY_LIVE = false;

/**
 * Real sign-in on top of sample money (a device build with Turnkey ids set).
 * Anything a person could act on with real funds is hidden: deposit and receive
 * addresses, the sample recovery phrase, and importing a wallet.
 */
export const PREVIEW_MONEY = TURNKEY_LIVE && !MONEY_LIVE;
