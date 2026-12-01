import ArrivingActivity, { type ArrivingProps } from './ArrivingActivity';

let current: ReturnType<typeof ArrivingActivity.start> | null = null;

/** Puts money on its way in on the Lock Screen and in the Dynamic Island. */
export function startArriving(props: ArrivingProps) {
  try {
    current = ArrivingActivity.start(props, 'gloam://');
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
