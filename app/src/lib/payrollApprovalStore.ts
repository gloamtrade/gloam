/**
 * Where payroll approvals live on the payer's side (the rules in
 * lib/payrollApproval): the approvers, and the runs sent out for approval with
 * their replies.
 *
 * Kept like saved schedules (lib/payrollSchedule): in this browser only, per
 * signed-in account (lib/accountSlot), sealed under the same device key as the
 * private balance, never on a server and not in the recovery backup. A run
 * waiting for approval holds names, Gloam addresses and amounts, so it is
 * sealed like a run. An approval that comes back is also kept with the stored
 * run (lib/payrollStore attachApproval), which the engine reads.
 */
import type { Hex } from "viem";
import { scopedKey, writableKey } from "./accountSlot";
import { openJson, sealJson } from "./noteVault";
import type { PayrollBatch } from "./payroll";
import { changePolicy, type ApprovalPolicy, type Approver, type RunApproval } from "./payrollApproval";

/** A run sent out for approval: the run as asked, its salt, and the reply once it is back. */
export type ApprovalAsk = {
  /** The run as it will pay (for a draft) or as stored (a paused run asking again). */
  batch: PayrollBatch;
  /** A list not paid yet (it becomes a run once approved), or a stored run asking again. */
  source: "draft" | "run";
  salt: Hex;
  askedAt: number;
  /** Whether the link shows the approver each line (the payer's choice). */
  withLines: boolean;
  reply?: RunApproval;
};

export type ApprovalsState = { policy: ApprovalPolicy | null; asks: ApprovalAsk[] };

/** The first account's; every other sign-in's key carries a suffix (lib/accountSlot). */
export const STORE_KEY = "gloam.payroll.approvals.v1";
const STORE_LOCK = "gloam-payroll-approvals";
/** Runs waiting for approval kept at once, across every network: the oldest goes first. */
const MAX_ASKS = 20;

const EMPTY: ApprovalsState = { policy: null, asks: [] };

function storedRaw(): string | null {
  if (typeof window === "undefined") return null;
  const key = scopedKey(STORE_KEY);
  return key ? window.localStorage.getItem(key) : null;
}

function isState(v: unknown): v is ApprovalsState {
  const s = v as Partial<ApprovalsState> | null;
  return Boolean(s) && Array.isArray(s!.asks) && (s!.policy === null || typeof s!.policy === "object");
}

/** `forWrite` refuses when something is stored that can't be opened: writing would replace it. */
async function readAll(forWrite = false, raw = storedRaw()): Promise<ApprovalsState> {
  if (typeof window === "undefined" || !raw) return EMPTY;
  const all = await openJson<ApprovalsState>(raw);
  if (isState(all)) return all;
  if (forWrite) throw new Error("Your approvers could not be opened in this browser, so nothing was changed.");
  return EMPTY;
}

export function loadApprovals(): Promise<ApprovalsState> {
  return readAll();
}

/** Calls `onChange` when another tab changes approvals, so two payroll tabs agree. */
export function onApprovalsChangedElsewhere(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === scopedKey(STORE_KEY)) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

function withStoreLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: { request: (n: string, f: () => Promise<T>) => Promise<T> } } | undefined)
    ?.locks;
  return locks?.request ? locks.request(STORE_LOCK, fn) : fn();
}

let writeQueue: Promise<void> = Promise.resolve();
function queue(task: () => Promise<void>): Promise<void> {
  const run = writeQueue.then(task);
  writeQueue = run.catch(() => undefined);
  return run;
}

/** Change what is stored, under a cross-tab lock (lib/payrollSchedule mutate, the same way). */
function mutate(change: (s: ApprovalsState) => ApprovalsState): Promise<void> {
  return queue(async () => {
    const key = writableKey(STORE_KEY);
    await withStoreLock(async () => {
      for (let attempt = 0; ; attempt++) {
        const raw = window.localStorage.getItem(key);
        const next = change(await readAll(true, raw));
        const sealed = await sealJson(next);
        if (window.localStorage.getItem(key) !== raw && attempt < 5) continue;
        window.localStorage.setItem(key, sealed);
        return;
      }
    });
  });
}

/** Ask for `next` as the approvers: at once from none, otherwise after the wait (lib/payrollApproval changePolicy). */
export function setApprovers(next: readonly Approver[], now = Date.now()): Promise<void> {
  return mutate((s) => ({ ...s, policy: changePolicy(s.policy, next, now) }));
}

/** Keep a run sent for approval. A run asked again replaces its earlier ask. */
export function saveAsk(ask: ApprovalAsk): Promise<void> {
  return mutate((s) => {
    const rest = s.asks.filter((a) => a.batch.id !== ask.batch.id);
    return { ...s, asks: [ask, ...rest].slice(0, MAX_ASKS) };
  });
}

/** Keep the reply that came back for run `id`. */
export function saveReply(id: string, reply: RunApproval): Promise<void> {
  return mutate((s) => ({ ...s, asks: s.asks.map((a) => (a.batch.id === id ? { ...a, reply } : a)) }));
}

export function removeAsk(id: string): Promise<void> {
  return mutate((s) => ({ ...s, asks: s.asks.filter((a) => a.batch.id !== id) }));
}
