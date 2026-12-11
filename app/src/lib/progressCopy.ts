/**
 * The lines a flow shows while it runs: which step it is on, when it has more
 * than one, and how long a proof takes on this vault. A post-quantum proof is
 * made in about a second once the prover's files are on hand; a Groth16 proof
 * (a note in a network's old vault) takes 10 to 30 seconds.
 */
import type { ProofSystem } from "@gloamtrade/sdk";

/** `text` as step `at` of `of` ("Step 1 of 2: setting the amount aside…"), or as it is for a one-step flow. */
export function withStep(text: string, at: number, of: number): string {
  if (of <= 1) return text;
  return `Step ${at} of ${of}: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

/** An onStatus that shows every line as step `at` of `of`. */
export function stepStatus(onStatus: (s: string) => void, at: number, of: number): (s: string) => void {
  return (s) => onStatus(withStep(s, at, of));
}

/** The line shown while a proof is made: `text`, with how long it takes where that is long. */
export function provingLine(text: string, system: ProofSystem | undefined): string {
  return system === "pq" ? `${text}…` : `${text}, this takes 10 to 30 seconds…`;
}
