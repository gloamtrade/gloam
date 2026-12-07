/// <reference lib="webworker" />
/**
 * The post-quantum prover's worker. Proving takes seconds of CPU, so it runs
 * here instead of on the page. The prover's WebAssembly is loaded lazily, on
 * the first proof, and kept for the next ones.
 *
 * In: { id, circuit, input, base }. Out: { id, proof, publicInputs, ms } or { id, error }.
 */
import type { PqCircuit } from "@gloamtrade/sdk";
import { fetchPinned, pqFilesFor } from "./artifacts";
import { loadPqBackend } from "./backend";

type Ask = { id: number; circuit: PqCircuit; input: Record<string, string | string[]>; base: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (ev: MessageEvent<Ask>) => {
  const { id, circuit, input, base } = ev.data;
  const t0 = performance.now();
  try {
    const files = pqFilesFor(circuit, base);
    const [r1cs, wasm, prover] = await Promise.all([
      fetchPinned(files.r1cs.url, files.r1cs.sha256),
      fetchPinned(files.wasm.url, files.wasm.sha256),
      fetchPinned(files.prover.url, files.prover.sha256),
    ]);
    const backend = await loadPqBackend(prover);
    const out = await backend.prove({ circuit, r1cs, wasm, input });
    const publicInputs = out.publicInputs.map((x) => BigInt(x).toString());
    scope.postMessage({ id, proof: out.proof, publicInputs, ms: Math.round(performance.now() - t0) });
  } catch (e) {
    scope.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
