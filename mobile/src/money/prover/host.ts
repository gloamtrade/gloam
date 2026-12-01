import type { PageRequest } from './types';

/**
 * The queue between the app and the hidden WebView (proofs and money-engine
 * requests). The WebView mounts the first time anything is asked for (wanted),
 * and every request waits until its page says it is ready.
 */
type Waiting = { resolve: (o: unknown) => void; reject: (e: Error) => void };

let nextId = 1;
const waiting = new Map<number, Waiting>();
const queue: { id: number; req: PageRequest }[] = [];
let inject: ((js: string) => void) | null = null;
let wanted = false;
const listeners = new Set<() => void>();

function send(id: number, req: PageRequest) {
  inject?.(`window.gloamRun(${id}, ${JSON.stringify(req)}); true;`);
}

export function request<T>(req: PageRequest): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (o: unknown) => void, reject });
    if (inject) send(id, req);
    else queue.push({ id, req });
    if (!wanted) {
      wanted = true;
      listeners.forEach((l) => l());
    }
  });
}

/** The page loaded: everything queued goes in. */
export function attach(fn: (js: string) => void) {
  inject = fn;
  for (const q of queue.splice(0)) send(q.id, q.req);
}

/** The page went away (reload or crash): its requests fail, new ones queue. */
export function detach(reason: string) {
  inject = null;
  for (const [id, w] of waiting) {
    w.reject(new Error(reason));
    waiting.delete(id);
  }
}

export function answer(raw: string): 'ready' | void {
  let msg: { ready?: boolean; id?: number; ok?: boolean; result?: unknown; error?: string };
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (msg.ready) return 'ready';
  const w = msg.id ? waiting.get(msg.id) : undefined;
  if (!w || !msg.id) return;
  waiting.delete(msg.id);
  if (msg.ok && msg.result !== undefined) w.resolve(msg.result);
  else w.reject(new Error(msg.error ?? 'The request failed'));
}

export function subscribeWanted(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const isWanted = () => wanted;
