/**
 * The notes key in the phone's secure storage: the iOS Keychain or the Android
 * Keystore, readable only while the phone is unlocked and never synced or
 * restored to another device (WHEN_UNLOCKED_THIS_DEVICE_ONLY).
 */
import { fromB64, toB64 } from './seal';
import type { KeyStore } from './keyStore';

const SERVICE = 'gloam.phone-notes.key.v1';

type Keychain = typeof import('react-native-keychain');

function chain(): Keychain {
  // Loaded on first use: Expo Go has no keychain module, and real money needs a real build anyway.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('react-native-keychain') as Keychain;
}

export const keyStore: KeyStore = {
  get: async () => {
    const got = await chain().getGenericPassword({ service: SERVICE });
    return got ? fromB64(got.password) : null;
  },
  set: async (k) => {
    const kc = chain();
    const ok = await kc.setGenericPassword('gloam', toB64(k), { service: SERVICE, accessible: kc.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    if (!ok) throw new Error("Couldn't save the notes key on this phone");
  },
  clear: async () => {
    await chain().resetGenericPassword({ service: SERVICE });
  },
};
