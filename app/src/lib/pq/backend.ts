/**
 * The hash-based prover as a PqBackend (@gloamtrade/sdk pqWasmBackend), from
 * pq-core's WebAssembly build. The module's bytes come in already checked
 * against their pin (lib/pq/artifacts); nothing is fetched here.
 *
 * The backend draws each proof's randomness itself (crypto.getRandomValues):
 * nothing in the app passes or keeps a seed.
 */
import { pqWasmBackend, type PqWasmBackend } from "@gloamtrade/sdk";

let loaded: Promise<PqWasmBackend> | null = null;

/** The prover, instantiated once per worker from `proverWasm`, kept for the next proofs. */
export function loadPqBackend(proverWasm: Uint8Array): Promise<PqWasmBackend> {
  if (!loaded) {
    const p = pqWasmBackend(proverWasm);
    loaded = p;
    // a module that failed to start is not kept, so the next proof tries again
    p.catch(() => {
      if (loaded === p) loaded = null;
    });
  }
  return loaded;
}
