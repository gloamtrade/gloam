import type { ArrivingProps } from './ArrivingActivity';

// Live Activities are iPhone only (arriving.ios.ts). Elsewhere these do nothing.
export function startArriving(_props: ArrivingProps) {}
export function updateArriving(_props: ArrivingProps) {}
export function endArriving(_props: ArrivingProps) {}
export function clearArriving() {}
