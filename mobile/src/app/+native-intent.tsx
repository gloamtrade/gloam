/**
 * Every URL the system opens the app with passes through here first. A payment
 * request or claim link is kept for Home (src/links/opened.ts) and the app goes
 * Home; any other gloam.trade address also lands Home, since the app has no page
 * by that name. A sign-in coming back (Google on Android returns to gloam:// with
 * its state and token) belongs to the sign-in browser waiting for it, so the app
 * doesn't move. Everything else (gloam://settings and the like) is left alone.
 */
import { asSiteUrl, keepIncoming, readIncoming } from '@/links/opened';

/** An OAuth answer: the app's own scheme carrying a state, token or code. */
const SIGN_IN_RETURN = /^gloam:\/\/.*[?&#](state|id_token|code)=/i;

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const link = readIncoming(path);
    if (link) {
      keepIncoming(link);
      return '/';
    }
    // Empty: expo-router doesn't navigate, and the waiting sign-in reads the URL itself.
    if (SIGN_IN_RETURN.test(path)) return '';
    return /^https?:/i.test(path) && asSiteUrl(path) ? '/' : path;
  } catch {
    return path;
  }
}
