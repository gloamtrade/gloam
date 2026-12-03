import { Platform } from 'react-native';

/** Where this phone keeps passkeys: iCloud Keychain on iPhone, Google Password Manager on Android. */
export const PASSKEY_HOME = Platform.OS === 'android' ? 'Google Password Manager' : 'iCloud Keychain';

/** What this phone calls its own lock: Face ID on iPhone, biometrics on Android. */
export const BIO_NAME = Platform.OS === 'android' ? 'Biometrics' : 'Face ID';

/**
 * Whether this phone may sell a @name in the app. Not on iPhone: App Store rule
 * 3.1.1 says minting or unlocking something with crypto inside the app must go
 * through Apple's in-app purchase, and a name paid in GLOAM is exactly that. An
 * iPhone still shows a name the account already has; it just doesn't sell one.
 */
export const SELLS_NAMES = Platform.OS !== 'ios';
