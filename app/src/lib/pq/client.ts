/**
 * Post-quantum proofs in the browser: the vault circuits (shield, transfer,
 * unshield) proved with the hash-based prover in a worker (lib/pq/worker), with
 * the same inputs and public inputs as Groth16. The SDK's pqProver checks that
 * the proof's public inputs are the witness's before it is used.
 *
 * Recording demo: the SDK's stub (tagged bytes the size of a real proof, no
 * vault accepts them), after the time a real proof takes.
 */
import type { Hex } from "viem";
import { pqProver, stubPqBackend, type PqBackend, type PqCircuit } from "@gloamtrade/sdk";
import { readDemo } from "@/lib/demoFlag";
import { DEMO_MS, jitter, sleep } from "@/lib/demo/store";

type Reply = { id: number; proof?: Uint8Array | Hex; publicInputs?: string[]; ms?: number; error?: string };

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (r: Reply) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (ev: MessageEvent<Reply>) => {
    const job = waiting.get(ev.data.id);
    if (!job) return;
    waiting.delete(ev.data.id);
    if (ev.data.error) job.reject(new Error(ev.data.error));
    else job.resolve(ev.data);
  };
  w.onerror = (ev) => {
    // A worker that fails to start fails every proof waiting on it; the next proof starts a new one.
    const err = new Error(ev.message || "The prover stopped. Refresh and try again.");
    for (const job of waiting.values()) job.reject(err);
    waiting.clear();
    w.terminate();
    worker = null;
  };
  worker = w;
  return w;
}

/** The last post-quantum proof's time in ms, per circuit (for the timing line in dev tools and the browser check). */
export const lastPqProveMs: Partial<Record<PqCircuit, number>> = {};

/** The worker as a PqBackend: the page sends the circuit and input, the worker loads and checks its own files. */
const workerBackend: PqBackend = {
  kind: "pq",
  prove: ({ circuit, input }) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, {
        resolve: (r) => {
          if (typeof r.ms === "number") lastPqProveMs[circuit] = r.ms;
          resolve({ proof: r.proof!, publicInputs: r.publicInputs ?? [] });
        },
        reject,
      });
      getWorker().postMessage({ id, circuit, input, base: `${self.location.origin}/circuits` });
    }),
  verify: async () => {
    throw new Error("Post-quantum proofs are checked by the vault.");
  },
};

const NO_FILES = async () => ({ blob: new Uint8Array(0), wasm: new Uint8Array(0) });

let proving = 0;

/** A post-quantum proof is being made in this tab right now. */
export function provingPqNow(): boolean {
  return proving > 0;
}

/** Prove one vault circuit post-quantum: { proofBytes, publicSignals } like the Groth16 path. */
export async function provePqInBrowser(
  circuit: PqCircuit,
  input: Record<string, string | string[]>
): Promise<{ proofBytes: Hex; publicSignals: string[] }> {
  proving++;
  try {
    if (readDemo()) {
      await sleep(jitter(DEMO_MS.proof));
      return await pqProver({ backend: stubPqBackend(), circuit, load: NO_FILES })(input);
    }
    return await pqProver({ backend: workerBackend, circuit, load: NO_FILES })(input);
  } finally {
    proving--;
  }
}
