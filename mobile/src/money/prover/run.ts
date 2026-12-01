import { request } from './host';
import type { ProveOutput, ProveRequest } from './types';

/** On a phone the proof is made in the hidden proving WebView (ProverHost). */
export function run(req: ProveRequest): Promise<ProveOutput> {
  return request(req);
}
