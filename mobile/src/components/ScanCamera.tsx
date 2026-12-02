/**
 * The camera, reading QR codes. Loaded only through Scan.tsx: expo-camera reaches
 * for its native module the moment it loads, and an update can land on a build
 * made before the camera was added.
 */
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef } from 'react';
import { AppState, Linking, View } from 'react-native';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

export type ScanProps = {
  /** The text in the first code read. Called once. */
  onCode: (text: string) => void;
  /** One line under the camera: what to point it at. */
  hint: string;
};

export function ScanCamera({ onCode, hint }: ScanProps) {
  const p = usePalette();
  const [perm, ask, recheck] = useCameraPermissions();
  const read = useRef(false);

  // The person tapped Scan, so the system asks right away the first time.
  useEffect(() => {
    if (perm && !perm.granted && perm.status === 'undetermined') void ask();
  }, [perm, ask]);

  // Back from Settings with the camera turned on: read the permission again.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void recheck();
    });
    return () => sub.remove();
  }, [recheck]);

  const square = { width: '100%', aspectRatio: 1, borderRadius: 24, overflow: 'hidden' } as const;

  if (!perm?.granted) {
    const blocked = !!perm && perm.status === 'denied' && !perm.canAskAgain;
    return (
      <View style={{ paddingTop: 16, gap: 18 }}>
        <View style={[square, { backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 32 }]}>
          <Icon name="scan" size={30} color={p.textSoft} />
          {perm && perm.status !== 'undetermined' ? (
            <T size={15} tone="soft" style={{ textAlign: 'center' }}>
              {blocked ? 'The camera is off for Gloam. Turn it on in Settings to scan.' : 'Gloam needs the camera to read the code.'}
            </T>
          ) : null}
        </View>
        {perm && perm.status !== 'undetermined' ? (
          blocked ? (
            <Button label="Open Settings" kind="secondary" onPress={() => void Linking.openSettings()} />
          ) : (
            <Button label="Allow camera" onPress={() => void ask()} />
          )
        ) : null}
      </View>
    );
  }

  return (
    <View style={{ paddingTop: 16, gap: 14 }}>
      <View style={[square, { backgroundColor: '#0B0C0E' }]}>
        <CameraView
          style={{ flex: 1 }}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={({ data }) => {
            if (read.current || !data?.trim()) return;
            read.current = true;
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            onCode(data.trim());
          }}
        />
        {/* Where to hold the code. Drawn over the picture, never part of what's read. */}
        <View pointerEvents="none" style={{ position: 'absolute', top: '18%', left: '18%', right: '18%', bottom: '18%', borderRadius: 22, borderWidth: 2, borderColor: 'rgba(255,255,255,0.85)' }} />
      </View>
      <T size={14} tone="soft" style={{ textAlign: 'center' }}>
        {hint}
      </T>
    </View>
  );
}
