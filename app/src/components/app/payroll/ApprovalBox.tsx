"use client";

import { useState, type FormEvent } from "react";
import { approvalLines, approverLabel, requestLink, runSummary, type ApprovalCheck } from "@/lib/payrollApproval";
import type { ApprovalAsk } from "@/lib/payrollApprovalStore";
import { ApprovalIcon, whenLabel } from "./approvalUi";
import type { PayrollApprovals, ReplyResult } from "./usePayrollApprovals";

export type ApprovalState = "none" | "changed" | "waiting" | "checking" | "approved" | "refused";

/** Where one run stands: never asked, asked and waiting, approved, or refused (and why). */
export function approvalState(ask: ApprovalAsk | null, matches: boolean, check: ApprovalCheck | null, hasApproval: boolean): ApprovalState {
  if (check?.ok) return "approved";
  if (ask && !matches) return "changed";
  if (ask && !ask.reply) return "waiting";
  if (hasApproval || ask?.reply) return check ? "refused" : "checking";
  return "none";
}

/** The link the approver opens. Lines go in only when the payer chose to show them. */
export function askLink(ask: ApprovalAsk): string {
  const run = runSummary(ask.batch, ask.salt);
  return requestLink(
    window.location.origin,
    ask.withLines ? { v: 1, run, lines: approvalLines(ask.batch.rows), salt: ask.salt } : { v: 1, run }
  );
}

/**
 * A run's approval, inside its card: the state in one line, and while it waits
 * the reply box and the choice to show each line. The ask and copy buttons are
 * the card's own main button in the draft (`actions` false), or here on a
 * paused run (`actions` true).
 */
export function ApprovalBox({
  approvals,
  state,
  ask,
  check,
  actions,
  asking,
  onAsk,
  copied,
  onCopy,
}: {
  approvals: PayrollApprovals;
  state: ApprovalState;
  ask: ApprovalAsk | null;
  check: ApprovalCheck | null;
  actions: boolean;
  asking?: boolean;
  onAsk?: () => void;
  copied: string | null;
  onCopy: (key: string, text: string) => void;
}) {
  const [reply, setReply] = useState("");
  const [result, setResult] = useState<ReplyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const who = approvals.inForce.map(approverLabel).join(" or ");

  async function take(e: FormEvent) {
    e.preventDefault();
    if (busy || !reply.trim()) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await approvals.takeReply(reply);
      setResult(r);
      if (r.ok) setReply("");
    } finally {
      setBusy(false);
    }
  }

  const head =
    state === "approved" && check?.ok
      ? { icon: "check" as const, tone: "text-sealed", text: `Approved by ${approverLabel(check.approver)}` }
      : state === "waiting"
        ? { icon: "clock" as const, tone: "text-foreground", text: "Waiting for approval" }
        : state === "changed"
          ? { icon: "alert" as const, tone: "text-warn", text: "The list changed since you asked" }
          : state === "refused"
            ? { icon: "alert" as const, tone: "text-warn", text: check && !check.ok && check.code === "rejected" ? "Rejected" : "Not approved" }
            : state === "checking"
              ? { icon: "clock" as const, tone: "text-mute", text: "Checking the approval…" }
              : { icon: "people" as const, tone: "text-foreground", text: "Needs an approval" };

  const body =
    state === "approved" && check?.ok
      ? `Good until ${whenLabel(check.reply.expiresAt * 1000)}. Any change to the run needs a fresh one.`
      : state === "waiting"
        ? `Send the link to ${who}. Then open their reply here, or paste it below.`
        : state === "changed"
          ? "Ask again, so the approver signs this version."
          : state === "refused" && check && !check.ok
            ? check.message
            : state === "none"
              ? `${who} signs this run before it pays.`
              : null;

  return (
    <div className="rounded-[14px] border border-line p-4" aria-live="polite">
      <p className={`flex items-center gap-2 text-[13.5px] ${head.tone}`}>
        <ApprovalIcon name={head.icon} className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0">{head.text}</span>
      </p>
      {body && <p className="mt-1 break-words text-[12.5px] leading-relaxed text-mute">{body}</p>}

      {actions && state !== "approved" && state !== "checking" && (
        <div className="mt-3">
          {state === "waiting" && ask ? (
            <button type="button" onClick={() => onCopy("approval-link", askLink(ask))} className="btn btn-ghost btn-block h-10">
              <ApprovalIcon name={copied === "approval-link" ? "check" : "link"} className="h-3.5 w-3.5" />
              {copied === "approval-link" ? "Copied" : "Copy approval link"}
            </button>
          ) : (
            <button type="button" disabled={asking} onClick={onAsk} className="btn btn-ghost btn-block h-10">
              {asking ? "Saving…" : state === "none" ? "Ask for approval" : "Ask again"}
            </button>
          )}
        </div>
      )}

      {state === "waiting" && ask && (
        <>
          <button
            type="button"
            role="switch"
            aria-checked={ask.withLines}
            onClick={() => void approvals.setWithLines(ask, !ask.withLines)}
            className="mt-3 flex min-h-10 w-full items-center gap-3 text-left"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] text-foreground">Show each line</span>
              <span className="block text-[12px] leading-relaxed text-mute">
                {ask.withLines
                  ? "The link carries every name, address and amount. Send it to your approver and no one else."
                  : "Off. The link shows the total and the number of people."}
              </span>
            </span>
            <span
              aria-hidden
              className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors duration-200 ${
                ask.withLines ? "bg-foreground" : "bg-line-strong"
              }`}
            >
              <span
                className={`absolute left-0.5 h-5 w-5 rounded-full bg-panel shadow-sm transition-transform duration-200 motion-reduce:transition-none ${
                  ask.withLines ? "translate-x-4" : "translate-x-0"
                }`}
              />
            </span>
          </button>
          <form onSubmit={(e) => void take(e)} className="mt-3 flex items-center gap-2">
            <label className="sr-only" htmlFor={`reply-${ask.batch.id}`}>
              The approver&apos;s reply link
            </label>
            <input
              id={`reply-${ask.batch.id}`}
              value={reply}
              onChange={(e) => {
                setReply(e.target.value);
                setResult(null);
              }}
              placeholder="Paste their reply link"
              spellCheck={false}
              autoComplete="off"
              className="gl-input h-10 min-w-0 flex-1 text-[13px]"
            />
            <button type="submit" disabled={busy || !reply.trim()} className="btn btn-ghost btn-sm h-10 shrink-0">
              {busy ? "Checking…" : "Add"}
            </button>
          </form>
        </>
      )}

      {/* a pasted reply that was taken shows as the state above; only one that wasn't needs a line here */}
      {result && state === "waiting" && (
        <p role="status" className={`mt-2 text-[12.5px] leading-relaxed ${result.ok ? "text-sealed" : "text-warn"}`}>
          {result.message}
        </p>
      )}

      {ask && state !== "approved" && (
        <button
          type="button"
          onClick={() => void approvals.cancelAsk(ask.batch.id)}
          className="btn btn-quiet btn-sm -ml-3 mt-1 h-10 text-mute hover:text-foreground"
        >
          Cancel request
        </button>
      )}
    </div>
  );
}
