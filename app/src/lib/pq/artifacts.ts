/**
 * The hash-based prover's files under /circuits/pq (app/public/circuits/pq),
 * pinned by SHA-256 in the SDK (PQ_ARTIFACTS) and checked before every use,
 * like the Groth16 keys (lib/circuitArtifacts). The witness generator is the
 * circuit's existing circom .wasm, pinned there.
 *
 * Runs in the prover's worker (lib/pq/worker) and in tests: fetch and
 * crypto.subtle only, no window.
 */
import { CIRCUIT_SHA256, PQ_ARTIFACTS, PQ_NOT_READY_MESSAGE, pqArtifactsReady, type PqCircuit } from "@gloamtrade/sdk";

/** Where the files are served from: /circuits on the app, absolute in the worker. */
export type PqFileSet = {
  /** The circuit's .pqc blob (never its .r1cs). */
  blob: { url: string; sha256: string };
  /** The circom witness generator. */
  wasm: { url: string; sha256: string };
  /** The prover's WebAssembly module. */
  prover: { url: string; sha256: string };
};

/** The files that prove `circuit`, under `base` (default "/circuits"). Throws while the prover is not in this build. */
export function pqFilesFor(circuit: PqCircuit, base = "/circuits"): PqFileSet {
  if (!pqArtifactsReady()) throw new Error(PQ_NOT_READY_MESSAGE);
  const root = base.replace(/\/+$/, "");
  return {
    blob: { url: `${root}/${PQ_ARTIFACTS.blob[circuit].file}`, sha256: PQ_ARTIFACTS.blob[circuit].sha256 },
    wasm: { url: `${root}/${circuit}.wasm`, sha256: CIRCUIT_SHA256.wasm[circuit] },
    prover: { url: `${root}/${PQ_ARTIFACTS.prover.file}`, sha256: PQ_ARTIFACTS.prover.sha256 },
  };
}

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

const cache = new Map<string, Promise<Uint8Array>>();

async function load(url: string, fetcher: typeof fetch, mode: RequestCache): Promise<ArrayBuffer> {
  const res = await fetcher(url, { cache: mode });
  if (!res.ok) throw new Error(`Missing prover file ${url} (${res.status}).`);
  return res.arrayBuffer();
}

/**
 * The bytes of `url`, only if their SHA-256 is `sha256`. Kept per URL and pin
 * for the life of the worker; a failed fetch or a mismatch is not kept, so the
 * next proof tries again.
 *
 * The browser's own copy is used when it is fresh (the files keep for a day:
 * next.config headers), so a proof on a later visit asks the server nothing.
 * The bytes are checked either way: a copy from before a deploy that changed a
 * file fails its pin, and is fetched once more past the cache before anything
 * is refused.
 */
export function fetchPinned(url: string, sha256: string, fetcher: typeof fetch = fetch): Promise<Uint8Array> {
  const key = `${url}:${sha256}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const want = sha256.toLowerCase();
  const p = (async () => {
    let buf = await load(url, fetcher, "default");
    let got = hex(await crypto.subtle.digest("SHA-256", buf));
    if (got !== want) {
      buf = await load(url, fetcher, "reload");
      got = hex(await crypto.subtle.digest("SHA-256", buf));
    }
    if (got !== want) {
      throw new Error(`Prover file hash mismatch for ${url}. Expected ${sha256.slice(0, 12)}... got ${got.slice(0, 12)}..., refuse to prove.`);
    }
    return new Uint8Array(buf);
  })();
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  return p;
}
