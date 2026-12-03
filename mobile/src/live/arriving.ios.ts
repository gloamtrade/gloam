import { requireOptionalNativeModule } from 'expo';

import type { ArrivingProps } from './ArrivingActivity';

type Activity = { update: (p: ArrivingProps) => Promise<void>; end: (how: 'default' | 'immediate', p?: ArrivingProps) => Promise<void> };

let current: Activity | null = null;

/**
 * Loaded on first use, not at startup: Expo Go and older builds don't have
 * the widget module, and the app must still open there.
 */
function load(): { start: (p: ArrivingProps, url: string) => Activity } | null {
  // Ask first: requiring the module where it isn't built in reports an error even when caught.
  if (!requireOptionalNativeModule('ExpoWidgets')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('./ArrivingActivity').default;
  } catch {
    return null;
  }
}

/** Puts money on its way in on the Lock Screen and in the Dynamic Island. */
export function startArriving(props: ArrivingProps) {
  // One at a time: starting again carries on the one already showing, so none is left behind.
  if (current) return updateArriving(props);
  try {
    current = load()?.start(props, 'gloam://') ?? null;
  } catch {
    current = null; // Live Activities turned off, or an older iPhone
  }
}

export function updateArriving(props: ArrivingProps) {
  current?.update(props).catch(() => {});
}

/** Ends it with the final state, then iOS clears it from the Lock Screen. */
export function endArriving(props: ArrivingProps) {
  current?.end('default', props).catch(() => {});
  current = null;
}

/** Takes it off at once (sign-out): nothing of this account stays on the Lock Screen. */
export function clearArriving() {
  current?.end('immediate').catch(() => {});
  current = null;
}
