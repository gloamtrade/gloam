/**
 * Links that open the app: a payment request (gloam.trade/r#...) or a claim link
 * (gloam.trade/c#..., or the older #claim= form). The system hands the URL to
 * app/+native-intent, which keeps it here and sends the app Home. Home opens Send
 * or Claim with it once nothing else is open, so a link that arrives before
 * sign-in or Face ID waits for them. Kept in memory only: a link is never saved.
 */
import { useSyncExternalStore } from 'react';

import { readScanned } from '@/money/scanned';

export type Incoming = { kind: 'request' | 'claim'; text: string };

const SITE = /^https:\/\/(www\.)?gloam\.trade(\/|$)/i;

/** A gloam.trade address in any form the system may hand over. gloam://r#x stands for gloam.trade/r#x. */
export function asSiteUrl(url: string): string | null {
  const t = url.trim().replace(/^gloam:\/\/\/?/i, 'https://www.gloam.trade/');
  return SITE.test(t) ? t : null;
}

/** The request or claim link in an incoming URL, or null for anything else. */
export function readIncoming(url: string): Incoming | null {
  const t = asSiteUrl(url);
  if (!t) return null;
  const s = readScanned(t);
  return s.kind === 'request' || s.kind === 'claim' ? { kind: s.kind, text: s.text } : null;
}

let pending: Incoming | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

/**
 * Keeps a link for Home. One at a time: while a link's Send or Claim is open
 * (it stays pending until that closes), a second link is let go rather than
 * replacing a payment midway, where its result would be lost; open it again after.
 */
export function keepIncoming(link: Incoming) {
  if (pending) return;
  pending = link;
  tell();
}

/** Hands the waiting link over once, and forgets it. */
export function takeIncoming(): Incoming | null {
  const link = pending;
  pending = null;
  if (link) tell();
  return link;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useIncoming(): Incoming | null {
  return useSyncExternalStore(subscribe, () => pending);
}
