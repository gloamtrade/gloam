"use client";

import { useState, type FormEvent } from "react";
import type { Address } from "viem";
import { approverKey, approverLabel, shortAddr, type Approver } from "@/lib/payrollApproval";
import { APPROVAL_NOTE, ApprovalIcon, whenLabel } from "./approvalUi";
import type { PayrollApprovals } from "./usePayrollApprovals";

function who(list: readonly Approver[]): string {
  return list.map(approverLabel).join(", ");
}

/** The approvers: who has to approve a run before it pays, and a change that is waiting its day. */
export function ApprovalsCard({ approvals, payer }: { approvals: PayrollApprovals; payer: Address | undefined }) {
  const { inForce, next, pendingAt } = approvals;
  const [adding, setAdding] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextKeys = new Set(next.map(approverKey));
  const on = inForce.length > 0;

  async function add(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const why = await approvals.addApprover(input, payer);
      if (why) setError(why);
      else {
        setInput("");
        setAdding(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function act(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="gl-card max-sm:p-5 sm:p-6" aria-labelledby="payroll-approvals">
      <div className="flex items-center justify-between gap-3">
        <h2 id="payroll-approvals" className="text-[17px] text-foreground">
          Approvals
        </h2>
        {!adding && (on || pendingAt) && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="btn btn-quiet btn-sm -mr-3 h-9 text-mute hover:text-foreground"
          >
            Add approver
          </button>
        )}
      </div>

      {!on && !pendingAt && !adding && (
        <>
          <p className="mt-3 text-[13px] leading-relaxed text-mute">
            Have a second person approve each run before it pays.
          </p>
          <button type="button" onClick={() => setAdding(true)} className="btn btn-ghost btn-sm mt-4 h-10">
            Add an approver
          </button>
        </>
      )}

      {on && (
        <ul className="-mx-2 mt-3 space-y-0.5">
          {inForce.map((a) => (
            <li key={approverKey(a)} className="flex min-h-[48px] items-center gap-3 rounded-[12px] px-2">
              <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface text-foreground">
                <ApprovalIcon name="check" className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] text-foreground">{approverLabel(a)}</span>
                {a.kind === "name" && <span className="tnum block text-[12px] text-mute">{shortAddr(a.holder)}</span>}
              </span>
              {nextKeys.has(approverKey(a)) ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act(() => approvals.removeApprover(a))}
                  className="btn btn-quiet btn-sm h-10 px-3 text-mute hover:text-foreground"
                  aria-label={`Remove ${approverLabel(a)}`}
                >
                  Remove
                </button>
              ) : (
                <span className="shrink-0 pr-1 text-[12px] text-faint">Leaving</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {pendingAt && (
        <div className="mt-3 rounded-[14px] bg-surface px-4 py-3">
          <p className="flex items-center gap-2 text-[13px] text-foreground">
            <ApprovalIcon name="clock" className="h-3.5 w-3.5 shrink-0" />
            Changes on {whenLabel(pendingAt)}
          </p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-mute">
            {next.length ? `Then: ${who(next)}.` : "Then runs pay without an approval."}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(approvals.cancelChange)}
            className="btn btn-quiet btn-sm -ml-3 mt-1 h-10 text-mute hover:text-foreground"
          >
            Keep as is
          </button>
        </div>
      )}

      {adding && (
        <form onSubmit={(e) => void add(e)} className="mt-4">
          <label className="block">
            <span className="mb-1.5 block text-[13px] text-mute">Wallet address or Gloam name</span>
            <input
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                setError(null);
              }}
              placeholder="0x… or @name"
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              className="gl-input h-11 text-[14px]"
            />
          </label>
          {error && (
            <p role="alert" className="mt-2 text-[12.5px] text-danger">
              {error}
            </p>
          )}
          <div className="mt-3 flex items-center gap-1">
            <button type="submit" disabled={busy || !input.trim()} className="btn btn-ghost btn-sm h-10">
              {busy ? "Checking…" : "Add"}
            </button>
            <button
              type="button"
              onClick={() => {
                setAdding(false);
                setInput("");
                setError(null);
              }}
              className="btn btn-quiet btn-sm h-10 text-mute hover:text-foreground"
            >
              Cancel
            </button>
          </div>
          {(on || pendingAt) && <p className="mt-2 text-[12.5px] text-mute">Changes to your approvers take a day.</p>}
        </form>
      )}

      {!adding && error && (
        <p role="alert" className="mt-3 text-[12.5px] text-danger">
          {error}
        </p>
      )}

      {(on || pendingAt) && (
        <p className="mt-4 border-t border-line pt-4 text-[12.5px] leading-relaxed text-mute">{APPROVAL_NOTE}</p>
      )}
    </section>
  );
}
