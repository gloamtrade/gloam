"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import { useShownAccount } from "../AccountScope";
import { useWalletState } from "@/hooks/useWalletState";
import { lookupGloamName } from "@/hooks/useGloamName";
import { getNetwork, NETWORK_KEYS } from "@/lib/networks";
import { publicClientFor } from "@/lib/rhClient";
import type { PayrollBatch } from "@/lib/payroll";
import { attachApproval } from "@/lib/payrollStore";
import { PAYROLL_APPROVALS } from "@/lib/payrollApprovalsFlag";
import {
  MAX_APPROVERS,
  approvalGate,
  approverKey,
  approverLabel,
  approversNext,
  approversNow,
  checkRunApproval,
  hasReply,
  newSalt,
  parseApproverInput,
  readReply,
  runSummary,
  sameRun,
  shortAddr,
  type ApprovalCheck,
  type Approver,
  type ContractCheck,
  type HolderReader,
  type StoredApproval,
} from "@/lib/payrollApproval";
import {
  loadApprovals,
  onApprovalsChangedElsewhere,
  removeAsk,
  saveAsk,
  saveReply,
  setApprovers,
  type ApprovalAsk,
  type ApprovalsState,
} from "@/lib/payrollApprovalStore";

/** The wallet holding a Gloam name now, read from the registry on Robinhood Chain mainnet. */
export const readHolder: HolderReader = async (name) => {
  const r = await lookupGloamName(name);
  return r === "failed" ? "failed" : r ? r.holder : null;
};

/** A smart-wallet approver (a Safe, say): its signature checked on the run's own chain. */
export const contractCheck: ContractCheck = async ({ typed, text, signature, signer, chainId }) => {
  const net = NETWORK_KEYS.map(getNetwork).find((n) => n.chainId === chainId);
  if (!net) return false;
  const client = publicClientFor(net);
  if (await client.verifyTypedData({ address: signer, ...typed, signature }).catch(() => false)) return true;
  return client.verifyMessage({ address: signer, message: text, signature }).catch(() => false);
};

const EMPTY: ApprovalsState = { policy: null, asks: [] };

/** What taking a reply did, and the run it was for (a stored run asking again can be opened from it). */
export type ReplyResult = { ok: boolean; message: string; runId?: string; source?: ApprovalAsk["source"] };

/**
 * Payroll approvals on the payer's side (lib/payrollApproval): the approvers,
 * the runs sent out for approval, the replies, and the engine's gate. Off,
 * in the demo, or with no one signed in, `on` is false and nothing here acts.
 */
export function usePayrollApprovals({ demo }: { demo: boolean }) {
  const shownAccount = useShownAccount();
  const on = PAYROLL_APPROVALS && !demo && Boolean(shownAccount);
  const [state, setState] = useWalletState<ApprovalsState>(on ? shownAccount : null, EMPTY);
  const [loaded, setLoaded] = useWalletState<boolean>(on ? shownAccount : null, false);
  // a pending change applies, and an approval runs out, while the page stays open
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, [on]);

  const take = useCallback(
    (s: ApprovalsState) => {
      setState(s);
      setLoaded(true);
      setNow(Date.now());
    },
    [setState, setLoaded]
  );
  const reload = useCallback(async () => take(await loadApprovals()), [take]);

  useEffect(() => {
    if (!on) return;
    let live = true;
    let reads = 0;
    // only the newest read lands, so a slow one can't put back an older state
    const read = () => {
      const n = ++reads;
      void loadApprovals().then((s) => {
        if (live && n === reads) take(s);
      });
    };
    read();
    const stop = onApprovalsChangedElsewhere(read);
    return () => {
      live = false;
      stop();
    };
  }, [on, take]);

  const inForce = useMemo(() => approversNow(state.policy, now), [state.policy, now]);
  const next = useMemo(() => approversNext(state.policy, now), [state.policy, now]);
  const pendingAt = state.policy?.pending && now < state.policy.pending.at ? state.policy.pending.at : null;
  /** Every run needs an approval before it pays. */
  const required = on && inForce.length > 0;
  /** For PayrollEngineDeps.approval: undefined while approvals are off. */
  const gate = useMemo(() => approvalGate({ on, approvers: inForce, readHolder, contractCheck }), [on, inForce]);

  const check = useCallback(
    (run: PayrollBatch, approval: StoredApproval | undefined): Promise<ApprovalCheck> =>
      checkRunApproval({ run, approval, approvers: inForce, now: Date.now(), readHolder, contractCheck }),
    [inForce]
  );

  // ------------------------------------------------------------ approvers

  /** Add someone; returns why not, or null. A Gloam name is pinned to the wallet holding it now. */
  const addApprover = useCallback(
    async (input: string, payer: Address | undefined): Promise<string | null> => {
      const parsed = parseApproverInput(input);
      if ("error" in parsed) return parsed.error;
      let a: Approver;
      if (parsed.kind === "name") {
        const record = await lookupGloamName(parsed.name);
        if (record === "failed") return `Couldn't read @${parsed.name}. Try again in a moment.`;
        if (!record) return `No one holds @${parsed.name}.`;
        a = { kind: "name", name: parsed.name, holder: record.holder };
      } else {
        a = parsed;
      }
      const wallet = a.kind === "wallet" ? a.address : a.holder;
      if (payer && wallet.toLowerCase() === payer.toLowerCase()) return "That's your own wallet. An approver has to be someone else.";
      const list = approversNext((await loadApprovals()).policy, Date.now());
      if (list.some((x) => (x.kind === "wallet" ? x.address : x.holder).toLowerCase() === wallet.toLowerCase())) {
        return `${approverLabel(a)} is already on the list.`;
      }
      if (list.length >= MAX_APPROVERS) return `Up to ${MAX_APPROVERS} approvers.`;
      await setApprovers([...list, a]);
      await reload();
      return null;
    },
    [reload]
  );

  const removeApprover = useCallback(
    async (a: Approver) => {
      const list = approversNext((await loadApprovals()).policy, Date.now());
      await setApprovers(list.filter((x) => approverKey(x) !== approverKey(a)));
      await reload();
    },
    [reload]
  );

  /** Keep the approvers in force, dropping a change that is waiting. */
  const cancelChange = useCallback(async () => {
    await setApprovers(approversNow((await loadApprovals()).policy, Date.now()));
    await reload();
  }, [reload]);

  // ------------------------------------------------------------ asks

  /** Send `batch` for approval: a fresh salt, so an earlier reply never counts for it. */
  const ask = useCallback(
    async (batch: PayrollBatch, source: ApprovalAsk["source"], withLines = false): Promise<ApprovalAsk> => {
      const a: ApprovalAsk = { batch, source, salt: newSalt(), askedAt: Date.now(), withLines };
      await saveAsk(a);
      await reload();
      return a;
    },
    [reload]
  );

  const setWithLines = useCallback(
    async (a: ApprovalAsk, withLines: boolean) => {
      await saveAsk({ ...a, withLines });
      await reload();
    },
    [reload]
  );

  const cancelAsk = useCallback(
    async (id: string) => {
      await removeAsk(id);
      await reload();
    },
    [reload]
  );

  /** The ask for a stored run, if it asked again. */
  const askForRun = useCallback(
    (id: string) => state.asks.find((a) => a.source === "run" && a.batch.id === id) ?? null,
    [state.asks]
  );

  /**
   * The latest list sent for approval from this network and vault, and whether
   * `candidate` (the list as it is now) is that same run.
   */
  /** The latest list sent for approval from this network, vault and payer. */
  const latestDraftAsk = useCallback(
    (where: Pick<PayrollBatch, "chainId" | "pool" | "employer">): ApprovalAsk | null =>
      state.asks.find(
        (x) =>
          x.source === "draft" &&
          x.batch.chainId === where.chainId &&
          x.batch.pool.toLowerCase() === where.pool.toLowerCase() &&
          x.batch.employer.toLowerCase() === where.employer.toLowerCase()
      ) ?? null,
    [state.asks]
  );

  const askForDraft = useCallback(
    (candidate: PayrollBatch | null): { ask: ApprovalAsk; matches: boolean } | null => {
      if (!candidate) return null;
      const a = latestDraftAsk(candidate);
      if (!a) return null;
      let matches = false;
      try {
        matches = sameRun(runSummary(candidate, a.salt), runSummary(a.batch, a.salt), { ignoreId: true });
      } catch {
        matches = false;
      }
      return { ask: a, matches };
    },
    [latestDraftAsk]
  );

  // ------------------------------------------------------------ replies

  /** Take a reply link (or what it carries): kept when it approves or rejects a run waiting here. Sets no state. */
  const keepReply = useCallback(
    async (text: string): Promise<ReplyResult> => {
      const reply = readReply(text);
      if (!reply) return { ok: false, message: "That isn't an approval link. Copy the whole link the approver sent." };
      const current = await loadApprovals();
      const a = current.asks.find((x) => x.batch.id === reply.run.id);
      if (!a) return { ok: false, message: "This reply is for a run that isn't waiting for approval in this browser." };
      const approval: StoredApproval = { salt: a.salt, reply };
      const r = await check(a.batch, approval);
      if (!r.ok && r.code === "changed") {
        return { ok: false, message: "This reply is for an earlier version of the run. Send the approver the new link." };
      }
      if (!r.ok && r.code !== "rejected") return { ok: false, message: r.message };
      await saveReply(a.batch.id, reply);
      if (r.ok && a.source === "run") await attachApproval(a.batch.id, approval);
      const about = { runId: a.batch.id, source: a.source };
      return r.ok ? { ok: true, message: `Approved by ${approverLabel(r.approver)}.`, ...about } : { ok: false, message: r.message, ...about };
    },
    [check]
  );

  const takeReply = useCallback(
    async (text: string): Promise<ReplyResult> => {
      const r = await keepReply(text);
      await reload();
      return r;
    },
    [keepReply, reload]
  );

  // A reply link opened here (#approval=…), on load or pasted into this tab's address bar: taken
  // once the account's approvals are read, then cleared from the address bar.
  const [linkResult, setLinkResult] = useWalletState<ReplyResult | null>(on ? shownAccount : null, null);
  useEffect(() => {
    if (!on || !loaded) return;
    let live = true;
    const fromHash = () => {
      const hash = window.location.hash;
      if (!hasReply(hash)) return;
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      void keepReply(hash).then(async (r) => {
        const s = await loadApprovals();
        if (!live) return;
        take(s);
        setLinkResult(r);
      });
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => {
      live = false;
      window.removeEventListener("hashchange", fromHash);
    };
  }, [on, loaded, keepReply, take, setLinkResult]);

  /** "@ada" when a listed name is pinned to this wallet, else the short address. */
  const labelFor = useCallback(
    (wallet: string) => {
      const a = [...inForce, ...next].find((x) => (x.kind === "wallet" ? x.address : x.holder).toLowerCase() === wallet.toLowerCase());
      return a ? approverLabel(a) : shortAddr(wallet);
    },
    [inForce, next]
  );

  return {
    on,
    loaded,
    labelFor,
    now,
    required,
    inForce,
    next,
    pendingAt,
    gate,
    check,
    asks: state.asks,
    addApprover,
    removeApprover,
    cancelChange,
    ask,
    setWithLines,
    cancelAsk,
    askForRun,
    askForDraft,
    latestDraftAsk,
    takeReply,
    linkResult,
    clearLinkResult: () => setLinkResult(null),
  };
}

export type PayrollApprovals = ReturnType<typeof usePayrollApprovals>;

/** The check of one run's approval, read again when the run, the approval or the approvers change. */
export function useApprovalCheck(
  approvals: Pick<PayrollApprovals, "on" | "check" | "inForce">,
  run: PayrollBatch | null,
  approval: StoredApproval | undefined
): ApprovalCheck | null {
  const [result, setResult] = useState<{ key: string; check: ApprovalCheck } | null>(null);
  const key = run && approval ? `${run.id}:${approval.salt}:${approval.reply.signature}:${approvals.inForce.map(approverKey).join(",")}` : "";
  useEffect(() => {
    if (!approvals.on || !run || !approval) return;
    let live = true;
    void approvals.check(run, approval).then((check) => {
      if (live) setResult({ key, check });
    });
    return () => {
      live = false;
    };
    // the key names everything the check reads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, approvals.on]);
  return result && result.key === key ? result.check : null;
}
