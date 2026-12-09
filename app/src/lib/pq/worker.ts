/**
 * The post-quantum prover's worker. Proving takes seconds of CPU, so it runs
 * here instead of on the page. The prover's WebAssembly is loaded lazily, on
 * the first proof, and kept for the next ones.
 *
 * In: { id, circuit, input, base }. Out: { id, proof, publicInputs, ms, proveMs } or { id, error };
 * ms is the whole job (files, module, proof), proveMs the witness and the proof alone.
 */
import type { PqCircuit } from "@gloamtrade/sdk";
import { fetchPinned, pqFilesFor } from "./artifacts";
import { loadPqBackend } from "./backend";

type Ask = { id: number; circuit: PqCircuit; input: Record<string, string | string[]>; base: string };

/**
 * The worker's own scope, typed here instead of through the "webworker" lib: that
 * lib's globals overlap the DOM's and would add about 13k lines to the whole app's
 * type check (and change its lib set, so a cached check starts over).
 */
type WorkerScope = {
  onmessage: ((ev: MessageEvent<Ask>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

const scope = self as unknown as WorkerScope;

scope.onmessage = async (ev: MessageEvent<Ask>) => {
  const { id, circuit, input, base } = ev.data;
  const t0 = performance.now();
  try {
    const files = pqFilesFor(circuit, base);
    const [blob, wasm, prover] = await Promise.all([
      fetchPinned(files.blob.url, files.blob.sha256),
      fetchPinned(files.wasm.url, files.wasm.sha256),
      fetchPinned(files.prover.url, files.prover.sha256),
    ]);
    const backend = await loadPqBackend(prover);
    const t1 = performance.now();
    const out = await backend.prove({ circuit, blob, wasm, input });
    const publicInputs = out.publicInputs.map((x) => BigInt(x).toString());
    const proof = typeof out.proof === "string" ? out.proof : out.proof.slice();
    const now = performance.now();
    const reply = { id, proof, publicInputs, ms: Math.round(now - t0), proveMs: Math.round(now - t1) };
    if (typeof proof === "string") scope.postMessage(reply);
    else scope.postMessage(reply, [proof.buffer]);
  } catch (e) {
    scope.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
