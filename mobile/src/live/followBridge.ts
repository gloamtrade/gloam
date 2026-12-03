import * as Haptics from 'expo-haptics';

import { OPEN_BRIDGE_KEY, type BridgeStage, type OpenBridge, bridgeStatus } from '@/money/bridgeIn';
import { save } from '@/storage';

import { clearArriving, endArriving, startArriving, updateArriving } from './arriving';

type Status = typeof bridgeStatus;
type Follow = { id: string; stage: BridgeStage; listeners: Set<(s: BridgeStage) => void>; stop: () => void };

export const bridgeStages = (o: OpenBridge) => [`Waiting for it on ${o.from}`, `Bringing it to ${o.land}`, 'In your Gloam wallet'];

const FINISHED = new Set<BridgeStage>(['done', 'failed', 'refunded']);

/** The one bring-in being followed. It keeps going when its tray closes, so the Lock Screen stays true. */
let following: Follow | null = null;

/**
 * Follows a bring-in with gloam.trade every 5 seconds until it lands or comes
 * back, keeping the Live Activity in step. Opening the same order again joins
 * the follow already running instead of starting a second one. `keep` clears
 * the saved order once it is finished (real orders only). Returns the unsubscribe.
 */
export function followBridge(order: OpenBridge, status: Status, keep: boolean, onStage: (s: BridgeStage) => void): () => void {
  if (following?.id !== order.requestId) {
    following?.stop();
    const f: Follow = { id: order.requestId, stage: 'waiting', listeners: new Set(), stop: () => {} };
    following = f;
    const stages = bridgeStages(order);
    startArriving({ title: `Coming from ${order.from}`, detail: stages[0], progress: 0.15, eta: order.from === 'Bitcoin' ? 'About 20 min' : 'A few minutes' });
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    f.stop = () => {
      live = false;
      if (timer) clearTimeout(timer);
      if (following === f) following = null;
    };
    const tick = async () => {
      const s = await status(order.requestId, order.depositAddress).catch(() => null);
      if (!live) return;
      if (s && s.stage !== f.stage) {
        f.stage = s.stage;
        if (s.stage === 'moving') updateArriving({ title: `Coming from ${order.from}`, detail: stages[1], progress: 0.55, eta: 'About a minute' });
        if (s.stage === 'done') {
          if (f.listeners.size) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          endArriving({ title: `Arrived from ${order.from}`, detail: 'In your Gloam wallet', progress: 1, eta: 'Done' });
        }
        if (s.stage === 'failed' || s.stage === 'refunded') endArriving({ title: `Back on ${order.from}`, detail: "It didn't come over", progress: 1, eta: 'Done' });
        f.listeners.forEach((l) => l(s.stage));
      }
      if (s && FINISHED.has(s.stage)) {
        // Finished either way: nothing left to follow.
        if (keep) save(OPEN_BRIDGE_KEY, null);
        f.stop();
        return;
      }
      timer = setTimeout(tick, 5000);
    };
    void tick();
  }
  const f = following!;
  f.listeners.add(onStage);
  if (f.stage !== 'waiting') onStage(f.stage);
  return () => {
    f.listeners.delete(onStage);
  };
}

/** Sign-out: stop following and take the Live Activity off at once. */
export function stopFollowingBridge() {
  following?.stop();
  clearArriving();
}
