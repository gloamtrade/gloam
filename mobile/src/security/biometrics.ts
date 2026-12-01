import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

import { whilePrompting } from './prompting';

/**
 * Face ID, Touch ID or the phone's fingerprint, falling back to the passcode.
 * A phone with no lock set can't be asked, so it passes: the app can't be more
 * locked than the phone it runs on. The web preview always passes.
 */
export async function confirmWithBiometrics(reason: string): Promise<boolean> {
  if (Platform.OS === 'web') return true;
  try {
    const [hardware, enrolled] = await Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync()]);
    if (!hardware || !enrolled) {
      const level = await LocalAuthentication.getEnrolledLevelAsync();
      if (level === LocalAuthentication.SecurityLevel.NONE) return true;
    }
    const r = await whilePrompting(() => LocalAuthentication.authenticateAsync({ promptMessage: reason, cancelLabel: 'Cancel', fallbackLabel: 'Use passcode', disableDeviceFallback: false }));
    return r.success;
  } catch {
    return false;
  }
}
