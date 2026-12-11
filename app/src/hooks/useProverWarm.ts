"use client";

/**
 * Warms the prover for a screen that proves, once it has been open a moment
 * (lib/pq/client warmPqProver): its circuits' files are on hand and the prover
 * started before the person presses the button, so the first proof doesn't
 * wait for them. Only on a network whose vault takes post-quantum proofs, and
 * only while `on` (the screen shows a flow that will prove).
 */
import { useEffect } from "react";
import type { PqCircuit } from "@gloamtrade/sdk";
import type { GloamNetwork } from "@/lib/networks";
import { warmPqProver } from "@/lib/pq/client";

/** How long a screen stays open before its warm-up starts: the screen's own first reads go first. */
export const PROVER_WARM_DELAY_MS = 1_200;

export function useProverWarm(network: Pick<GloamNetwork, "proofSystem">, circuits: readonly PqCircuit[], on = true): void {
  const pq = network.proofSystem === "pq";
  const key = circuits.join(",");
  useEffect(() => {
    if (!on || !pq || !key) return;
    const t = window.setTimeout(() => warmPqProver(key.split(",") as PqCircuit[]), PROVER_WARM_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [on, pq, key]);
}
