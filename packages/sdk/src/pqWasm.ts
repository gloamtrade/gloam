/**
 * The hash-based prover and verifier from their WebAssembly build (pq-core,
 * packages/pq-prover: pq_prover.wasm, plain C ABI, no imports), as a PqBackend
 * for the browser worker and node. A port of pq-core's js/index.mjs into the
 * SDK's build, without its node-only default file read; the SDK self-test runs
 * both on the same files, and each verifies the other's proofs.
 *
 * Zero knowledge rests on fresh randomness. Every proof's 32-byte seed is drawn
 * here, from crypto.getRandomValues (in node, the same CSPRNG as
 * crypto.randomBytes), and nowhere else: no caller passes, sees or derives a
 * seed, and a seed this process has already used is refused, so a broken random
 * source fails loudly instead of making linkable proofs. The seed and the
 * witness (it holds the note's secret) are wiped from the module's memory once
 * the proof is made.
 */
import type { PqBackend, PqCircuit, PqProveArgs } from "./pq.js";

/** BN254 scalar field modulus: every public input and witness value is below it. */
const FIELD_MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

/** Circuit ids the module and the proof's byte 4 use. */
export const PQ_CIRCUIT_IDS: Readonly<Record<PqCircuit, number>> = Object.freeze({ shield: 1, transfer: 2, unshield: 3 });
const NUM_PUBLIC: Readonly<Record<PqCircuit, number>> = Object.freeze({ shield: 3, transfer: 4, unshield: 5 });

/** The WebAssembly API, typed here so the SDK builds without the DOM library. */
type WasmApi = {
  instantiate(bytes: Uint8Array | ArrayBuffer, imports: Record<string, Record<string, unknown>>): Promise<{ instance: { exports: unknown } }>;
};

function wasmApi(): WasmApi {
  const api = (globalThis as { WebAssembly?: WasmApi }).WebAssembly;
  if (!api) throw new Error("WebAssembly is not available here, so no post-quantum proof can be made.");
  return api;
}

type Exports = {
  memory: { buffer: ArrayBuffer };
  pq_alloc(len: number): number;
  pq_free(ptr: number, len: number): void;
  pq_out_ptr(): number;
  pq_out_len(): number;
  pq_load_circuit(id: number, ptr: number, len: number): number;
  pq_prove(id: number, witnessPtr: number, witnessLen: number, seedPtr: number): number;
  pq_verify(id: number, proofPtr: number, proofLen: number, pubPtr: number, pubLen: number): number;
};

const ERRORS: Record<number, string> = {
  [-1]: "Unknown circuit.",
  [-2]: "This circuit file is not the pinned one.",
  [-3]: "This circuit file could not be read.",
  [-4]: "Load the circuit first.",
  [-5]: "The witness could not be read.",
  [-6]: "The witness does not satisfy the circuit.",
  [-7]: "The public inputs could not be read.",
};

function check(code: number): number {
  if (code < 0) throw new Error(ERRORS[code] ?? `Prover error ${code}.`);
  return code;
}

function words(values: readonly (bigint | string)[]): Uint8Array {
  const b = new Uint8Array(32 * values.length);
  values.forEach((v, i) => {
    let x = BigInt(v);
    if (x < 0n || x >= FIELD_MODULUS) throw new Error("A field element is out of range.");
    for (let j = 31; j >= 0; j--) {
      b[32 * i + j] = Number(x & 0xffn);
      x >>= 8n;
    }
  });
  return b;
}

function bytesOf(p: Uint8Array | string): Uint8Array {
  if (typeof p !== "string") return p;
  if (!/^0x([0-9a-fA-F]{2})*$/.test(p)) throw new Error("A proof must be bytes.");
  const out = new Uint8Array((p.length - 2) / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(p.slice(2 + 2 * i, 4 + 2 * i), 16);
  return out;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---------------------------------------------------------------- randomness

const usedSeeds = new Set<string>();

/** 32 fresh random bytes for one proof, never seen before in this process. */
function freshSeed(): Uint8Array {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (!c?.getRandomValues) throw new Error("No secure random source here, so no proof is made.");
  const seed = new Uint8Array(32);
  c.getRandomValues(seed);
  const key = Array.from(seed, (x) => x.toString(16).padStart(2, "0")).join("");
  if (seed.every((x) => x === 0) || usedSeeds.has(key)) {
    throw new Error("The random source repeated itself, so no proof is made.");
  }
  usedSeeds.add(key);
  return seed;
}

// ---------------------------------------------------------------- circom witness

function fnv64(str: string): [number, number] {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < str.length; i++) {
    h ^= BigInt(str.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return [Number(h >> 32n), Number(h & 0xffffffffn)];
}

function flat(v: unknown, out: bigint[] = []): bigint[] {
  if (Array.isArray(v)) v.forEach((x) => flat(x, out));
  else out.push(BigInt(v as string | number | bigint));
  return out;
}

type WitnessExports = {
  getFieldNumLen32(): number;
  readSharedRWMemory(i: number): number;
  writeSharedRWMemory(i: number, v: number): void;
  getRawPrime(): void;
  init(sanity: number): void;
  getInputSignalSize(hi: number, lo: number): number;
  setInputSignal(hi: number, lo: number, i: number): void;
  getInputSize(): number;
  getWitnessSize(): number;
  getWitness(i: number): void;
};

/** The circom witness (wire 0 = 1) for `input`, from the circuit's witness generator (circom 2.x wasm). */
export async function pqCircomWitness(witnessGenWasm: Uint8Array, input: Record<string, unknown>): Promise<bigint[]> {
  const { instance } = await wasmApi().instantiate(witnessGenWasm, {
    runtime: {
      exceptionHandler(code: number) {
        const why: Record<number, string> = {
          1: "signal not found",
          2: "too many signals set",
          3: "signal already set",
          4: "assert failed",
          5: "not enough memory",
          6: "input array too short",
        };
        throw new Error(`Witness generation failed: ${why[code] ?? "unknown error"}.`);
      },
      printErrorMessage() {},
      writeBufferMessage() {},
      showSharedRWMemory() {},
    },
  });
  const w = instance.exports as unknown as WitnessExports;
  const n32 = w.getFieldNumLen32();
  const read = () => {
    let x = 0n;
    for (let j = n32 - 1; j >= 0; j--) x = (x << 32n) | BigInt(w.readSharedRWMemory(j) >>> 0);
    return x;
  };
  w.getRawPrime();
  if (read() !== FIELD_MODULUS) throw new Error("The witness generator is not for the BN254 field.");
  w.init(1);
  let set = 0;
  for (const [name, value] of Object.entries(input)) {
    const [hi, lo] = fnv64(name);
    const vals = flat(value);
    const size = w.getInputSignalSize(hi, lo);
    if (size < 0) throw new Error(`The circuit has no input ${name}.`);
    if (vals.length !== size) throw new Error(`Input ${name} needs ${size} values.`);
    vals.forEach((v, i) => {
      let x = ((v % FIELD_MODULUS) + FIELD_MODULUS) % FIELD_MODULUS;
      for (let j = 0; j < n32; j++) {
        w.writeSharedRWMemory(j, Number(x & 0xffffffffn));
        x >>= 32n;
      }
      w.setInputSignal(hi, lo, i);
      set++;
    });
  }
  if (set < w.getInputSize()) throw new Error("Not every circuit input is set.");
  const n = w.getWitnessSize();
  const out = new Array<bigint>(n);
  for (let i = 0; i < n; i++) {
    w.getWitness(i);
    out[i] = read();
  }
  return out;
}

// ---------------------------------------------------------------- backend

/** The wasm prover as a PqBackend, plus loading a circuit blob ahead of a verify. */
export type PqWasmBackend = PqBackend & {
  /** Load a circuit's .pqc blob; the module refuses any blob whose Keccak is not the pinned one. */
  loadCircuit(circuit: PqCircuit, blob: Uint8Array): Promise<void>;
};

/**
 * The hash-based prover and verifier from `proverWasm` (pq_prover.wasm, checked
 * against its pin by the caller). One module instance per backend; keep the
 * backend for the next proofs.
 */
export async function pqWasmBackend(proverWasm: Uint8Array | ArrayBuffer): Promise<PqWasmBackend> {
  const { instance } = await wasmApi().instantiate(proverWasm, {});
  const ex = instance.exports as unknown as Exports;
  const loaded = new Map<PqCircuit, Uint8Array>();

  const idOf = (circuit: PqCircuit) => {
    const id = PQ_CIRCUIT_IDS[circuit];
    if (!id) throw new Error(`Unknown circuit ${String(circuit)}.`);
    return id;
  };
  const copyIn = (bytes: Uint8Array): [number, number] => {
    const ptr = ex.pq_alloc(bytes.length);
    new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
    return [ptr, bytes.length];
  };
  const free = ([ptr, len]: [number, number], wipe = false) => {
    if (wipe) new Uint8Array(ex.memory.buffer, ptr, len).fill(0);
    ex.pq_free(ptr, len);
  };

  async function loadCircuit(circuit: PqCircuit, blob: Uint8Array) {
    const id = idOf(circuit);
    const have = loaded.get(circuit);
    if (have && sameBytes(have, blob)) return;
    const a = copyIn(blob);
    try {
      check(ex.pq_load_circuit(id, a[0], a[1]));
    } finally {
      free(a);
    }
    loaded.set(circuit, blob.slice());
  }

  return {
    kind: "pq",
    loadCircuit,
    async prove({ circuit, blob, wasm, input }: PqProveArgs) {
      await loadCircuit(circuit, blob);
      const witness = await pqCircomWitness(wasm, input);
      const id = idOf(circuit);
      const wit = words(witness);
      const seed = freshSeed();
      const w = copyIn(wit);
      const s = copyIn(seed);
      wit.fill(0);
      seed.fill(0);
      try {
        check(ex.pq_prove(id, w[0], w[1], s[0]));
      } finally {
        free(w, true);
        free(s, true);
      }
      const proof = new Uint8Array(ex.memory.buffer, ex.pq_out_ptr(), ex.pq_out_len()).slice();
      return { proof, publicInputs: witness.slice(1, 1 + NUM_PUBLIC[circuit]) };
    },
    async verify(circuit, proof, publicInputs) {
      const id = idOf(circuit);
      if (!loaded.has(circuit)) throw new Error(ERRORS[-4]);
      let pubs: Uint8Array;
      let bytes: Uint8Array;
      try {
        pubs = words(publicInputs);
        bytes = bytesOf(proof);
      } catch {
        return false;
      }
      const p = copyIn(bytes);
      const q = copyIn(pubs);
      try {
        return check(ex.pq_verify(id, p[0], p[1], q[0], q[1])) === 1;
      } finally {
        free(p);
        free(q);
      }
    },
  };
}
