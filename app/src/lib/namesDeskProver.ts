/**
 * Transfer proofs on the server, for the names desk (lib/namesDeskServer): it
 * moves a payment into a note only it knows, refunds, and pays out, and each of
 * those is a private transfer it proves itself. Server only.
 *
 * The same files the app proves with, fetched once from gloam.trade/circuits
 * into a cache folder (GLOAM_ARTIFACTS_DIR, else the system temp folder) and
 * checked against the SHA-256 the SDK pins before each first use; a file that
 * does not match is fetched again once, then refused. A post-quantum vault
 * proves with the hash-based prover (its WebAssembly build and the circuit's
 * blob, pinned in the SDK's PQ_ARTIFACTS); an old vault with Groth16 and the
 * ceremony's final keys. Mirrors mcp/src/artifacts.ts.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  GLOAM_ARTIFACTS_URL,
  PQ_ARTIFACTS,
  PQ_NOT_READY_MESSAGE,
  artifactProver,
  circuitArtifactFiles,
  pqArtifactsReady,
  pqProver,
  pqWasmBackend,
  type CeremonyKind,
  type PqBackend,
  type PqWasmBackend,
  type Prover,
} from "@gloamtrade/sdk";

const SOURCE = (process.env.GLOAM_ARTIFACTS_SOURCE || GLOAM_ARTIFACTS_URL).replace(/\/+$/, "");
const CACHE = process.env.GLOAM_ARTIFACTS_DIR?.trim() || join(tmpdir(), "gloam-circuits");

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const checked = new Set<string>();

async function ensure(file: string, expected: string): Promise<string> {
  const dest = join(CACHE, file);
  if (checked.has(dest)) return dest;
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!existsSync(dest) || statSync(dest).size === 0) {
      const res = await fetch(`${SOURCE}/${file}`, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Could not fetch ${file}: HTTP ${res.status}`);
      writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    }
    if (sha256(dest) === expected) {
      checked.add(dest);
      return dest;
    }
    rmSync(dest, { force: true });
  }
  throw new Error(`${file} does not match its pinned SHA-256. Refusing to prove with it.`);
}

let wasm: Promise<PqWasmBackend> | null = null;

function pqBackend(): PqBackend {
  const load = (): Promise<PqWasmBackend> => {
    if (!wasm) {
      const p = (async () => {
        if (!pqArtifactsReady()) throw new Error(PQ_NOT_READY_MESSAGE);
        return pqWasmBackend(readFileSync(await ensure(PQ_ARTIFACTS.prover.file, PQ_ARTIFACTS.prover.sha256)));
      })();
      wasm = p;
      p.catch(() => {
        if (wasm === p) wasm = null;
      });
    }
    return wasm;
  };
  return {
    kind: "pq",
    async prove(args) {
      return (await load()).prove(args);
    },
    async verify() {
      throw new Error("The names desk does not verify proofs.");
    },
  };
}

/** The transfer prover for a vault: post-quantum or Groth16, with the network's key set. */
export function transferProver(system: "pq" | "groth16", ceremony: CeremonyKind): Prover {
  if (system === "pq") {
    if (!pqArtifactsReady()) throw new Error(PQ_NOT_READY_MESSAGE);
    return pqProver({
      backend: pqBackend(),
      circuit: "transfer",
      load: async () => {
        const pinned = PQ_ARTIFACTS.blob.transfer;
        const witness = circuitArtifactFiles("transfer", ceremony);
        const [blob, w] = await Promise.all([ensure(pinned.file, pinned.sha256), ensure(witness.wasm, witness.sha256.wasm)]);
        return { blob: readFileSync(blob), wasm: readFileSync(w) };
      },
    }) as Prover;
  }
  return async (input) => {
    const f = circuitArtifactFiles("transfer", ceremony);
    const [w, zkey] = await Promise.all([ensure(f.wasm, f.sha256.wasm), ensure(f.zkey, f.sha256.zkey)]);
    return artifactProver({ wasm: w, zkey })(input);
  };
}
