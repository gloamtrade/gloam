import { ENGINE_SOURCE } from './engine.generated';
import { RUNNER } from './page';
import { SNARKJS_SOURCE } from './snarkjs.generated';
import type { EngineAnswer, EngineRequest, ProveFile, ProveOutput, ProveRequest } from './types';

type PageWindow = Window & {
  gloamProve?: (req: ProveRequest) => Promise<ProveOutput>;
  gloamWarm?: (files: ProveFile[]) => Promise<{ loaded: number }>;
  gloamEngine?: { handle: (req: EngineRequest) => Promise<unknown> };
};

/** The web preview runs the proving page in the page itself: snarkjs, the runner and the engine go in once. */
function load(): PageWindow {
  const w = window as PageWindow;
  if (!w.gloamProve || !w.gloamEngine) {
    const el = document.createElement('script');
    el.textContent = `${SNARKJS_SOURCE}\n${RUNNER}\n${ENGINE_SOURCE}`;
    document.head.appendChild(el);
  }
  if (!w.gloamProve || !w.gloamEngine) throw new Error('The prover did not load');
  return w;
}

export async function run(req: ProveRequest): Promise<ProveOutput> {
  return load().gloamProve!(req);
}

export async function ask<R extends EngineRequest>(req: R): Promise<EngineAnswer[R['op']]> {
  if (req.op === 'warm') return (await load().gloamWarm!(req.files)) as EngineAnswer[R['op']];
  return (await load().gloamEngine!.handle(req)) as EngineAnswer[R['op']];
}
