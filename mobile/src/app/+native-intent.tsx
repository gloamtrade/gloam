/**
 * Every URL the system opens the app with passes through here first. A sign-in
 * coming back (Google on Android returns to gloam:// with its state and token)
 * belongs to the sign-in browser waiting for it, so the app doesn't move.
 * Everything else is left alone.
 */

/** An OAuth answer: the app's own scheme carrying a state, token or code. */
const SIGN_IN_RETURN = /^gloam:\/\/.*[?&#](state|id_token|code)=/i;

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  // Empty: expo-router doesn't navigate, and the waiting sign-in reads the URL itself.
  return SIGN_IN_RETURN.test(path) ? '' : path;
}
