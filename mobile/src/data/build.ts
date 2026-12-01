import Constants from 'expo-constants';
import * as Updates from 'expo-updates';

/**
 * Which code this phone is running: the app version, then the over-the-air
 * update it loaded (its date and short id), or "built in" when it runs the
 * code the install came with. Shown in Settings so a tester can tell they're
 * on the latest.
 */
export function buildLabel(): string {
  const version = Constants.expoConfig?.version ?? '1.0.0';
  if (!Updates.isEnabled || Updates.isEmbeddedLaunch || !Updates.updateId) return `Version ${version}, built in`;
  const at = Updates.createdAt;
  const when = at ? at.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  return `Version ${version}, update ${when ? `${when} ` : ''}(${Updates.updateId.slice(0, 6)})`;
}
