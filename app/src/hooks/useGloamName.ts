"use client";

import { useEffect, useState } from "react";
import { getNetwork } from "@/lib/networks";
import { publicClientFor } from "@/lib/rhClient";
import {
  GLOAM_NAMES_ADDRESS,
  NAMES_PQ_ADDRESS,
  gloamNamesAbi,
  gloamNamesPQAbi,
  isBlockedName,
  lookupNameRecord,
  namesReader,
  type NameRecord,
} from "@/lib/gloamNames";

export type NameLookup =
  | { status: "idle" }
  /** Names are not live yet (no registry address). */
  | { status: "off" }
  | { status: "loading" }
  /** A name the app never pays (Gloam's own, staff words, brands). Not looked up. */
  | { status: "blocked"; name: string }
  | { status: "found"; record: NameRecord }
  | { status: "none"; name: string }
  /** The registry could not be read just now; says nothing about the name. */
  | { status: "error"; name: string };

/** How long the text must sit still before a name is looked up, ms. */
export const NAME_DEBOUNCE_MS = 350;

type Result = Extract<NameLookup, { status: "found" } | { status: "none" } | { status: "error" }>;

/**
 * Read one name's record on Robinhood Chain mainnet: the record, null for
 * nobody, or "failed". With GloamNamesPQ live it is one read there, which adds
 * the ML-KEM-768 key to the registry's record; if that read fails, the registry
 * alone still gives the name's gloamr1 address, which pays the same person.
 * `strictPostQuantum` (right before sealing to a gloamr2 address) makes that
 * failed read "failed" instead, so the payment is never sealed classically.
 */
export function lookupGloamName(name: string, opts: { strictPostQuantum?: boolean } = {}): Promise<NameRecord | null | "failed"> {
  const registry = GLOAM_NAMES_ADDRESS;
  if (!registry) return Promise.resolve(null);
  const client = publicClientFor(getNetwork("robinhood-mainnet"));
  const pq = NAMES_PQ_ADDRESS;
  return lookupNameRecord(
    name,
    namesReader(
      pq ? (n) => client.readContract({ address: pq, abi: gloamNamesPQAbi, functionName: "resolve", args: [n] }) : null,
      (n) => client.readContract({ address: registry, abi: gloamNamesAbi, functionName: "resolve", args: [n] }),
      { strict: opts.strictPostQuantum }
    )
  );
}

/** lookupGloamName with a failed read treated as no record. */
export async function readGloamName(name: string): Promise<NameRecord | null> {
  const record = await lookupGloamName(name);
  return record === "failed" ? null : record;
}

/**
 * Look up a Gloam name for the Pay box: the Gloam address it pays, read from
 * the registry on Robinhood Chain mainnet whichever network the app is on.
 * Waits for the text to settle, drops an answer for a name that has since
 * changed, and treats any failure as "no such name". Pass null when the text
 * is not a name. `refresh` reads it again (after buying or changing a name).
 */
export function useGloamName(name: string | null, refresh = 0): NameLookup {
  const [state, setState] = useState<{ key: string; result: Result } | null>(null);
  const key = name ? `${name}:${refresh}` : "";

  useEffect(() => {
    if (!name || !GLOAM_NAMES_ADDRESS || isBlockedName(name)) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void lookupGloamName(name).then((record) => {
        if (stale) return;
        setState({
          key: `${name}:${refresh}`,
          result:
            record === "failed"
              ? { status: "error", name }
              : record
                ? { status: "found", record }
                : { status: "none", name },
        });
      });
    }, NAME_DEBOUNCE_MS);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [name, refresh]);

  if (!name) return { status: "idle" };
  if (!GLOAM_NAMES_ADDRESS) return { status: "off" };
  if (isBlockedName(name)) return { status: "blocked", name };
  if (!state || state.key !== key) return { status: "loading" };
  return state.result;
}
