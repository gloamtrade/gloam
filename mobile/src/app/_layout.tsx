import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActivityProvider } from '@/activity';
import { AuthProvider } from '@/auth/Auth';
import { LockGate } from '@/security/LockGate';
import { SessionProvider } from '@/session';
import { fontFiles, ThemeProvider, usePalette, useTheme } from '@/theme';

SplashScreen.preventAutoHideAsync();

function Shell() {
  const p = usePalette();
  const { scheme } = useTheme();
  return (
    <>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, animation: 'fade', contentStyle: { backgroundColor: p.bg } }} />
    </>
  );
}

export default function RootLayout() {
  const [loaded] = useFonts(fontFiles);

  useEffect(() => {
    if (loaded) SplashScreen.hideAsync();
  }, [loaded]);

  if (!loaded) return null;

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AuthProvider>
          <SessionProvider>
            <ActivityProvider>
              <LockGate>
                <Shell />
              </LockGate>
            </ActivityProvider>
          </SessionProvider>
        </AuthProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
