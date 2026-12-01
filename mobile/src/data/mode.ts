import { TURNKEY_LIVE } from '@/auth/config';

import { MONEY_LIVE } from './flags';

export { MONEY_LIVE, MONEY_SEND_LIVE } from './flags';

/**
 * Real sign-in on top of sample money (a device build with Turnkey ids set).
 * Anything a person could act on with real funds is hidden: deposit and receive
 * addresses, the sample recovery phrase, and importing a wallet.
 */
export const PREVIEW_MONEY = TURNKEY_LIVE && !MONEY_LIVE;
