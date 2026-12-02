import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActivityProvider } from '@/activity';
import { AuthProvider } from '@/auth/Auth';
import { AuthSync } from '@/auth/AuthSync';
import { TabBar } from '@/components/TabBar';
import { MoneyProvider } from '@/money/MoneyProvider';
import { ProverHost } from '@/money/prover/ProverHost';
import { PeopleProvider } from '@/people';
import { LockGate } from '@/security/LockGate';
import { SessionProvider } from '@/session';
import { fontFiles, ThemeProvider, usePalette, useTheme } from '@/theme';

SplashScreen.preventAutoHideAsync();

function Shell() {
  const p = usePalette();
  const { scheme } = useTheme();
  // Shown only once fonts, theme and the saved session are all back: then the splash can go.
  useEffect(() => {
    SplashScreen.hideAsync();
  }, []);
  return (
    <>
      <AuthSync />
      {/* The stack owns the status bar on iOS (view-controller based), so its style is set here, from the app's appearance. */}
      <Stack screenOptions={{ headerShown: false, animation: 'fade', contentStyle: { backgroundColor: p.bg }, statusBarStyle: scheme === 'dark' ? 'light' : 'dark' }} />
      <TabBar />
      <ProverHost />
    </>
  );
}

export default function RootLayout() {
  const [loaded] = useFonts(fontFiles);

  if (!loaded) return null;

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AuthProvider>
          <SessionProvider>
            <MoneyProvider>
              <ActivityProvider>
                <PeopleProvider>
                  <LockGate>
                    <Shell />
                  </LockGate>
                </PeopleProvider>
              </ActivityProvider>
            </MoneyProvider>
          </SessionProvider>
        </AuthProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
