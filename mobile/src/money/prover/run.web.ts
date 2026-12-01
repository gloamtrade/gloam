import { RUNNER } from './page';
import { SNARKJS_SOURCE } from './snarkjs.generated';
import type { ProveOutput, ProveRequest } from './types';

type ProvingWindow = Window & { gloamProve?: (req: ProveRequest) => Promise<ProveOutput> };

/** The web preview proves in the page itself: snarkjs and the runner go in once. */
export async function run(req: ProveRequest): Promise<ProveOutput> {
  const w = window as ProvingWindow;
  if (!w.gloamProve) {
    const el = document.createElement('script');
    el.textContent = `${SNARKJS_SOURCE}\n${RUNNER}`;
    document.head.appendChild(el);
  }
  if (!w.gloamProve) throw new Error('The prover did not load');
  return w.gloamProve(req);
}
