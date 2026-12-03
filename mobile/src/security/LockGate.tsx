import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import Animated, { FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Glow } from '@/components/Glow';
import { Mark } from '@/components/Mark';
import { T } from '@/components/T';
import { useSession, type Prefs } from '@/session';
import { usePalette } from '@/theme';

import { confirmWithBiometrics } from './biometrics';
import { prompting } from './prompting';

const AFTER: Record<Prefs['autoLock'], number> = { now: 0, '1m': 60_000, '5m': 300_000 };

/**
 * With Face ID on, the app opens locked and locks again after the chosen time
 * in the background. Nothing behind it shows until it opens.
 */
export function LockGate({ children }: { children: ReactNode }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { onboarded, prefs } = useSession();
  const guard = Platform.OS !== 'web' && onboarded && prefs.faceId;
  // A cold start with Face ID on opens locked.
  const [locked, setLocked] = useState(guard);
  // Signed out (or Face ID turned off), the lock goes: the next sign-in, maybe another account, starts open.
  const [wasGuard, setWasGuard] = useState(guard);
  if (guard !== wasGuard) {
    setWasGuard(guard);
    if (!guard) setLocked(false);
  }
  const [asking, setAsking] = useState(false);
  // Nothing private shows in the app switcher, on any screen.
  const [covered, setCovered] = useState(false);
  const away = useRef<number | null>(null);
  const after = AFTER[prefs.autoLock];

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = AppState.addEventListener('change', (state) => setCovered(state === 'background' || (state === 'inactive' && !prompting())));
    return () => sub.remove();
  }, []);

  // Lock again when the app comes back after long enough away.
  useEffect(() => {
    if (!guard) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') away.current = Date.now();
      if (state === 'active' && away.current !== null) {
        if (Date.now() - away.current >= after) setLocked(true);
        away.current = null;
      }
    });
    return () => sub.remove();
  }, [guard, after]);

  const unlock = async () => {
    if (asking) return;
    setAsking(true);
    const ok = await confirmWithBiometrics('Open Gloam');
    setAsking(false);
    if (ok) setLocked(false);
  };

  // Ask straight away when the lock shows, so most people never tap anything.
  useEffect(() => {
    if (!locked || !guard) return;
    const t = setTimeout(unlock, 250);
    return () => clearTimeout(t);
  }, [locked, guard]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <View style={{ flex: 1 }}>
      {children}
      {guard && locked ? (
        // No fade in: coming back, it takes over from the app-switcher cover in the same frame, and a fade would let the app show through.
        <Animated.View exiting={FadeOut.duration(260)} style={[StyleSheet.absoluteFill, { backgroundColor: p.bg, paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 16), paddingHorizontal: 22 }]}>
          <Glow height={520} />
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18 }}>
            <Mark size={64} ink={p.ink} paper={p.bg} />
            <T size={20} weight="bold">
              Gloam is locked
            </T>
          </View>
          <Button label={asking ? 'Checking' : 'Unlock'} icon="scan" busy={asking} onPress={unlock} />
        </Animated.View>
      ) : null}
      {covered && !(guard && locked) ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }]}>
          <Mark size={56} ink={p.ink} paper={p.bg} />
        </View>
      ) : null}
    </View>
  );
}
