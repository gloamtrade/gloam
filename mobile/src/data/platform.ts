import { Platform } from 'react-native';

/** Where this phone keeps passkeys: iCloud Keychain on iPhone, Google Password Manager on Android. */
export const PASSKEY_HOME = Platform.OS === 'android' ? 'Google Password Manager' : 'iCloud Keychain';

/** What this phone calls its own lock: Face ID on iPhone, biometrics on Android. */
export const BIO_NAME = Platform.OS === 'android' ? 'Biometrics' : 'Face ID';

/**
 * Whether the app may sell a @name. Not in either store app: App Store rule
 * 3.1.1 and Google Play's Payments policy both say a digital item bought inside
 * the app goes through the store's own billing, and a name paid in GLOAM is a
 * digital item. Neither has a carve-out for crypto (Play's only exceptions are
 * physical goods, peer-to-peer payments and gambling). The phone still shows a
 * name the account already has; names are claimed on gloam.trade. Only the web
 * preview keeps the flow, for design checks.
 */
export const SELLS_NAMES = Platform.OS === 'web';
