import { Platform } from 'react-native';

/** Where this phone keeps passkeys: iCloud Keychain on iPhone, Google Password Manager on Android. */
export const PASSKEY_HOME = Platform.OS === 'android' ? 'Google Password Manager' : 'iCloud Keychain';

/** What this phone calls its own lock: Face ID on iPhone, biometrics on Android. */
export const BIO_NAME = Platform.OS === 'android' ? 'Biometrics' : 'Face ID';
