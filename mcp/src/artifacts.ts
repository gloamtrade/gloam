/**
 * Provers run server-side in node, which needs the circuit artifacts as local
 * file paths (snarkjs cannot prove from a URL in node). This downloads each
 * circuit's wasm + zkey once into a cache dir and returns their paths.
 *
 * Two key sets: the testnet pools verify the dev keys, the mainnet pools the
 * trusted setup's final keys (served under /circuits/final and cached under
 * final/ here, so the two never mix). Every file is checked against the SHA-256
 * the SDK pins before it is used; a file that does not match is deleted and
 * fetched again once, then refused.
 *
 * shield backs gloam_execute_shield. transfer backs the private send that
 * settles an x402 or MPP payment and the payee's sweep; unshield backs cash out;
 * receipt backs the proof of a payment that VEYA anchors.
 *
 * A network moved to its post-quantum vault proves with the hash-based prover
 * instead: pq-core's WebAssembly build (pq/pq_prover.wasm), each circuit's .pqc
 * blob (pq/<circuit>.pqc) and the same circom witness generator, all pinned in
 * the SDK's PQ_ARTIFACTS and checked the same way. A build without those pins
 * refuses every post-quantum proof before anything is built (PQ_NOT_READY_MESSAGE).
 * Each proof's randomness is drawn inside the SDK's backend (pqWasmBackend:
 * crypto.getRandomValues, the CSPRNG crypto.randomBytes uses); nothing here
 * passes a seed.
 */
import { createHash } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  GLOAM_ARTIFACTS_URL,
  PQ_ARTIFACTS,
  PQ_NOT_READY_MESSAGE,
  circuitArtifactFiles,
  pqArtifactsReady,
  pqProver,
  pqWasmBackend,
  type CeremonyKind,
  type GloamCircuit,
  type PqBackend,
  type PqCircuit,
  type PqWasmBackend,
  type Prover,
} from "@gloamtrade/sdk";

const SOURCE = (process.env.GLOAM_ARTIFACTS_SOURCE || GLOAM_ARTIFACTS_URL).replace(/\/+$/, "");
// Per user (~/.gloam/circuits), not a shared temp dir another local user could write to
// between the hash check and the proof. GLOAM_ARTIFACTS_DIR still points it anywhere.
const CACHE = process.env.GLOAM_ARTIFACTS_DIR?.trim() || join(homedir(), ".gloam", "circuits");

export type CircuitName = GloamCircuit;

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const checked = new Set<string>();

async function ensure(file: string, expected: string): Promise<string> {
  const dest = join(CACHE, file);
  if (checked.has(dest)) return dest;
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!existsSync(dest) || statSync(dest).size === 0) {
      const res = await fetch(`${SOURCE}/${file}`);
      if (!res.ok) throw new Error(`Failed to fetch ${file} from ${SOURCE}: HTTP ${res.status}`);
      writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    }
    if (sha256(dest) === expected) {
      checked.add(dest);
      return dest;
    }
    rmSync(dest, { force: true });
  }
  throw new Error(`${file} from ${SOURCE} does not match its pinned SHA-256. Refusing to prove with it.`);
}

/** Local wasm + zkey paths for a circuit and key set, downloading and checking on first use. */
export async function circuitArtifacts(
  name: CircuitName,
  ceremony: CeremonyKind = "dev"
): Promise<{ wasm: string; zkey: string }> {
  const f = circuitArtifactFiles(name, ceremony);
  const [wasm, zkey] = await Promise.all([ensure(f.wasm, f.sha256.wasm), ensure(f.zkey, f.sha256.zkey)]);
  return { wasm, zkey };
}

/** Shield circuit artifacts (deposit proof). */
export function shieldArtifacts(ceremony: CeremonyKind = "dev") {
  return circuitArtifacts("shield", ceremony);
}

/** Transfer circuit artifacts (private send; settles an x402 or MPP payment, and sweeps). */
export function transferArtifacts(ceremony: CeremonyKind = "dev") {
  return circuitArtifacts("transfer", ceremony);
}

/** Unshield circuit artifacts (cash out). */
export function unshieldArtifacts(ceremony: CeremonyKind = "dev") {
  return circuitArtifacts("unshield", ceremony);
}

/** Receipt circuit artifacts (the proof of a payment, checked off chain). */
export function receiptArtifacts(ceremony: CeremonyKind = "dev") {
  return circuitArtifacts("receipt", ceremony);
}

/** The hash-based prover's files for a circuit: its .pqc blob and the circom witness generator, each checked against its pin. */
export async function pqCircuitFiles(circuit: PqCircuit, ceremony: CeremonyKind = "dev"): Promise<{ blob: Uint8Array; wasm: Uint8Array }> {
  if (!pqArtifactsReady()) throw new Error(PQ_NOT_READY_MESSAGE);
  const pinned = PQ_ARTIFACTS.blob[circuit];
  const witness = circuitArtifactFiles(circuit, ceremony);
  const [blob, wasm] = await Promise.all([ensure(pinned.file, pinned.sha256), ensure(witness.wasm, witness.sha256.wasm)]);
  return { blob: readFileSync(blob), wasm: readFileSync(wasm) };
}

let wasmBackend: Promise<PqWasmBackend> | null = null;

/** pq-core's prover module, fetched and checked against its pin once, then kept for the process. */
function loadedWasmBackend(): Promise<PqWasmBackend> {
  if (!wasmBackend) {
    const p = (async () => {
      if (!pqArtifactsReady()) throw new Error(PQ_NOT_READY_MESSAGE);
      const file = await ensure(PQ_ARTIFACTS.prover.file, PQ_ARTIFACTS.prover.sha256);
      return pqWasmBackend(readFileSync(file));
    })();
    wasmBackend = p;
    // a failed fetch or start is not kept, so the next proof tries again
    p.catch(() => {
      if (wasmBackend === p) wasmBackend = null;
    });
  }
  return wasmBackend;
}

/**
 * The hash-based prover in node: pq-core's WebAssembly build, loaded on the first
 * proof. Verifying loads the circuit's pinned blob first.
 */
export function pqNodeBackend(ceremony: CeremonyKind = "dev"): PqBackend {
  return {
    kind: "pq",
    async prove(args) {
      return (await loadedWasmBackend()).prove(args);
    },
    async verify(circuit, proof, publicInputs) {
      const backend = await loadedWasmBackend();
      await backend.loadCircuit(circuit, (await pqCircuitFiles(circuit, ceremony)).blob);
      return backend.verify(circuit, proof, publicInputs);
    },
  };
}

/** A post-quantum prover for a circuit, or a refusal before anything is built while the prover is not in this version. */
export function pqCircuitProver(circuit: PqCircuit, ceremony: CeremonyKind = "dev", backend: PqBackend = pqNodeBackend(ceremony)): Prover {
  if (!pqArtifactsReady()) throw new Error(PQ_NOT_READY_MESSAGE);
  return pqProver({ backend, circuit, load: () => pqCircuitFiles(circuit, ceremony) });
}
