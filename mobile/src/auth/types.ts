/** What the screens need from sign-in, the same whether it is real or the sample. */
export type AuthApi = {
  /** True when this build talks to Turnkey. */
  live: boolean;
  /** Sends a six-digit code to the email. */
  startEmail: (email: string) => Promise<void>;
  /** Checks the code, signs in (or signs up), and makes sure there is a Gloam wallet. */
  finishEmail: (code: string) => Promise<void>;
  apple: () => Promise<void>;
  google: () => Promise<void>;
  signOut: () => Promise<void>;
  /** The Gloam wallet's address, once signed in. */
  address: string | null;
  /** The one-time code's shape, set in the Turnkey dashboard (Gloam: 6 digits). */
  otp: { length: number; letters: boolean };
  /** Whether Turnkey holds a session: null while it is still loading, or in the sample flow. */
  signedIn: boolean | null;
};

/** A message fit to show, from whatever the sign-in threw. */
export function authMessage(e: unknown): string {
  // Turnkey wraps errors, so read the whole chain of causes.
  const parts: string[] = [];
  for (let x: unknown = e, i = 0; x && i < 5; x = (x as { cause?: unknown }).cause, i++) parts.push(x instanceof Error ? x.message : String(x));
  const raw = parts.join(' | ');
  if (/cancel|did not complete|dismiss/i.test(raw)) return 'Sign-in was closed before it finished.';
  if (/otp|code|verification/i.test(raw)) return "That code didn't work. Check it and try again.";
  if (/network|fetch|timeout/i.test(raw)) return "Couldn't reach the network. Try again.";
  return 'Sign-in didn\'t finish. Try again.';
}
