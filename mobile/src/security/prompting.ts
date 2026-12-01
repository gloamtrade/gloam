/**
 * iOS treats its own prompts (Face ID, Sign in with Apple, notification
 * permission) as the app going inactive. While one of ours is up, the
 * app-switcher cover stays off, so the screen behind the prompt doesn't flash
 * to the logo. Going to the background always covers.
 */
let open = 0;

export async function whilePrompting<T>(fn: () => Promise<T>): Promise<T> {
  open += 1;
  try {
    return await fn();
  } finally {
    // The app turns active again a beat after the prompt closes.
    setTimeout(() => {
      open = Math.max(0, open - 1);
    }, 600);
  }
}

export function prompting() {
  return open > 0;
}
