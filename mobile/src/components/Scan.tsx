/**
 * Scanning a payment code with the camera, where the build has one.
 *
 * Updates go out to every build on the same runtime, including ones made before
 * the camera module was added. CAN_SCAN is false there (and on web), so the Scan
 * button never shows, and ScanCamera (which loads expo-camera) is only required
 * the first time a scan opens.
 */
import { requireOptionalNativeModule } from 'expo';
import { lazy, Suspense } from 'react';
import { Platform } from 'react-native';

import type { ScanProps } from './ScanCamera';

export const CAN_SCAN = Platform.OS !== 'web' && requireOptionalNativeModule('ExpoCamera') != null;

const Camera = lazy(async () => ({ default: (await import('./ScanCamera')).ScanCamera }));

export function ScanView(props: ScanProps) {
  if (!CAN_SCAN) return null;
  return (
    <Suspense fallback={null}>
      <Camera {...props} />
    </Suspense>
  );
}
