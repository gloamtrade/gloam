import { Platform } from 'react-native';

/** Where this phone keeps passkeys: iCloud Keychain on iPhone, Google Password Manager on Android. */
export const PASSKEY_HOME = Platform.OS === 'android' ? 'Google Password Manager' : 'iCloud Keychain';
