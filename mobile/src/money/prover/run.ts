import { request } from './host';
import type { EngineAnswer, EngineRequest, ProveOutput, ProveRequest } from './types';

/** On a phone the proof is made in the hidden proving WebView (ProverHost). */
export function run(req: ProveRequest): Promise<ProveOutput> {
  return request<ProveOutput>(req);
}

/** On a phone the money engine runs in the same hidden WebView. */
export function ask<R extends EngineRequest>(req: R): Promise<EngineAnswer[R['op']]> {
  return request<EngineAnswer[R['op']]>(req);
}
