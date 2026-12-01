import type { ProveOutput, ProveRequest } from './types';

/**
 * The queue between prove() and the hidden WebView. The WebView mounts the
 * first time a proof is asked for (wanted), and every request waits until its
 * page says it is ready.
 */
type Waiting = { resolve: (o: ProveOutput) => void; reject: (e: Error) => void };

let nextId = 1;
const waiting = new Map<number, Waiting>();
const queue: { id: number; req: ProveRequest }[] = [];
let inject: ((js: string) => void) | null = null;
let wanted = false;
const listeners = new Set<() => void>();

function send(id: number, req: ProveRequest) {
  inject?.(`window.gloamRun(${id}, ${JSON.stringify(req)}); true;`);
}

export function request(req: ProveRequest): Promise<ProveOutput> {
  const id = nextId++;
  return new Promise<ProveOutput>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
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
  let msg: { ready?: boolean; id?: number; ok?: boolean; result?: ProveOutput; error?: string };
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (msg.ready) return 'ready';
  const w = msg.id ? waiting.get(msg.id) : undefined;
  if (!w || !msg.id) return;
  waiting.delete(msg.id);
  if (msg.ok && msg.result) w.resolve(msg.result);
  else w.reject(new Error(msg.error ?? 'The proof failed'));
}

export function subscribeWanted(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const isWanted = () => wanted;
