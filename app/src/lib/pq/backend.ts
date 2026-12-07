/**
 * The hash-based prover as a PqBackend (@gloamtrade/sdk), from its WebAssembly
 * build. The module's bytes come in already checked against their pin
 * (lib/pq/artifacts); nothing is fetched here.
 *
 * Until the prover's wasm build is in this repo (its glue next to this file and
 * its files pinned in the SDK's PQ_ARTIFACTS), loading it refuses with
 * PQ_NOT_READY_MESSAGE, and so does every post-quantum proof outside the
 * recording demo.
 */
import { PQ_NOT_READY_MESSAGE, type PqBackend } from "@gloamtrade/sdk";

let loaded: Promise<PqBackend> | null = null;

/** The prover, instantiated once per worker from `proverWasm`. */
export function loadPqBackend(proverWasm: Uint8Array): Promise<PqBackend> {
  void proverWasm;
  loaded ??= Promise.reject(new Error(PQ_NOT_READY_MESSAGE));
  loaded.catch(() => (loaded = null));
  return loaded;
}
