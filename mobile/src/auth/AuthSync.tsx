import { router } from 'expo-router';
import { useEffect } from 'react';

import { useSession } from '@/session';

import { useAuth } from './Auth';

/**
 * Keeps the app's saved sign-in in step with Turnkey's: when Turnkey's session
 * has ended (expired, or signed out elsewhere), the app goes back to the start
 * instead of showing home to nobody.
 */
export function AuthSync() {
  const auth = useAuth();
  const { onboarded, signOut } = useSession();
  useEffect(() => {
    if (!auth.live || auth.signedIn !== false || !onboarded) return;
    signOut();
    router.replace('/welcome');
  }, [auth.live, auth.signedIn, onboarded]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
