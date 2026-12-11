"use client";

import { useEffect, useState } from "react";
import { useSignMessage, useSignTypedData } from "wagmi";
import type { Hex } from "viem";
import { useAppAccount } from "@/lib/demo";
import { signInTo } from "@/lib/embeddedWallet";
import { getNetwork, NETWORK_KEYS } from "@/lib/networks";
import {
  REASON_MAX,
  approvalMessage,
  approvalText,
  approvalTypedData,
  cleanReason,
  readRequest,
  replyLink,
  shortAddr,
  type ApprovalDecision,
  type ApprovalLine,
  type ReadRequest,
  type RunApproval,
} from "@/lib/payrollApproval";
import { useNetwork } from "../NetworkProvider";
import { TokenLogo } from "../TokenLogo";
import { WalletMenu } from "../WalletMenu";
import { ApprovalIcon, exactAmount, peopleLabel, runAsset, runNetworkLabel, whenLabel } from "./approvalUi";

type Phase =
  | { k: "idle" }
  | { k: "rejecting" }
  | { k: "signing"; decision: ApprovalDecision }
  | { k: "done"; reply: RunApproval; link: string }
  | { k: "failed"; message: string };

function readHash(): ReadRequest {
  return readRequest(window.location.hash);
}

function turnedDown(e: unknown): boolean {
  const name = e instanceof Error ? e.name : "";
  const msg = e instanceof Error ? e.message : "";
  return name === "UserRejectedRequestError" || /reject|denied|cancel/i.test(msg);
}

/** Where a line pays: its Gloam name, a claim link, or the start and end of its Gloam address. */
function lineTo(l: ApprovalLine): string {
  if (l.payName) return `@${l.payName}`;
  if (l.kind === "link" || !l.recipient) return "Claim link";
  return l.recipient.length > 20 ? `${l.recipient.slice(0, 10)}…${l.recipient.slice(-6)}` : l.recipient;
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <dt className="shrink-0 text-mute">{k}</dt>
      <dd className="min-w-0 text-right text-foreground">{v}</dd>
    </div>
  );
}

/**
 * The approver's side of a payroll approval (lib/payrollApproval): the run
 * from the link's fragment, then approve or reject it with a wallet signature.
 * Nothing is sent anywhere: the signed reply is a link to send back.
 */
export function ApproveRun() {
  const [read, setRead] = useState<ReadRequest>(readHash);
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [reason, setReason] = useState("");
  const [copied, setCopied] = useState(false);
  const { address, isConnected, demo } = useAppAccount();
  const { solana, starknet, setNetworkKey } = useNetwork();
  const { signTypedDataAsync } = useSignTypedData();
  const { signMessageAsync } = useSignMessage();

  // another link opened in this tab
  useEffect(() => {
    const onHash = () => {
      setRead(readHash());
      setPhase({ k: "idle" });
      setReason("");
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  if (!read.ok) {
    return (
      <section className="gl-card mx-auto max-w-[560px] max-sm:p-5 sm:p-7">
        <p className="flex items-center gap-2 text-[17px] text-foreground">
          <ApprovalIcon name="alert" className="h-4 w-4 text-warn" />
          This link can&apos;t be read
        </p>
        <p className="mt-2 text-[13.5px] leading-relaxed text-mute">{read.message}</p>
      </section>
    );
  }

  const run = read.request.run;
  const lines = read.lines;
  const asset = runAsset(run.chainId, run.asset);
  const netLabel = runNetworkLabel(run.chainId);
  const isPayer = Boolean(address) && address!.toLowerCase() === run.payer.toLowerCase();
  const evmKey = NETWORK_KEYS.find((k) => getNetwork(k).chainId === run.chainId) ?? NETWORK_KEYS[0];
  const busy = phase.k === "signing";

  async function decide(decision: ApprovalDecision) {
    if (!address || busy || !read.ok) return;
    const m = approvalMessage({ run: read.request.run, decision, reason, approver: address });
    setPhase({ k: "signing", decision });
    try {
      let signature: Hex;
      try {
        signature = await signTypedDataAsync({ ...approvalTypedData(m), account: address });
      } catch (e) {
        if (turnedDown(e)) throw e;
        // a wallet that can't sign typed data signs the same approval as plain text
        signature = await signMessageAsync({ message: approvalText(m), account: address });
      }
      const reply: RunApproval = { v: 1, ...m, signature };
      setCopied(false);
      setPhase({ k: "done", reply, link: replyLink(window.location.origin, reply) });
    } catch (e) {
      setPhase(turnedDown(e) ? (decision === "reject" ? { k: "rejecting" } : { k: "idle" }) : { k: "failed", message: "Your wallet couldn't sign that. Try again." });
    }
  }

  async function copyLink(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the link is in the field to copy by hand */
    }
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] max-lg:gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-6">
      <section className="gl-card min-w-0 max-sm:p-5 sm:p-7">
        <p className="text-[13px] text-mute">Payroll run</p>
        <h2 className="mt-1 break-words text-[26px] font-light leading-tight tracking-[-0.012em] text-foreground">
          {run.title || "Payroll"}
        </h2>

        <dl className="mt-5 divide-y divide-line border-y border-line text-[13.5px]">
          <Row k="Asked by" v={<span className="tnum block break-all text-[12.5px]">{run.payer}</span>} />
          <Row k="Network" v={netLabel ?? `Chain ${run.chainId}`} />
          <Row
            k="Pays in"
            v={
              <span className="inline-flex items-center gap-2">
                {asset.logoId && <TokenLogo id={asset.logoId} symbol={asset.symbol} size={16} />}
                {asset.symbol}
              </span>
            }
          />
          <Row k="People" v={<span className="tnum">{run.people}</span>} />
          {run.payday && <Row k="Payday" v={<span className="tnum">{run.payday}</span>} />}
          {run.schedule && <Row k="Schedule" v="A saved schedule" />}
        </dl>

        {lines ? (
          <>
            <h3 className="mt-6 text-[15px] text-foreground">Each payment</h3>
            <ul className="-mx-2 mt-2 divide-y divide-line">
              {lines.map((l, i) => (
                <li key={i} className="flex items-start justify-between gap-4 px-2 py-3">
                  <span className="min-w-0">
                    <span className="block truncate text-[14px] text-foreground">{l.name || "No name"}</span>
                    <span className="tnum block truncate text-[12px] text-mute">{lineTo(l)}</span>
                    {l.note && <span className="block truncate text-[12px] text-faint">{l.note}</span>}
                  </span>
                  <span className="tnum shrink-0 text-[14px] text-foreground">
                    {exactAmount(l.amount, asset.decimals)} <span className="text-mute">{asset.symbol}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 flex items-center gap-1.5 text-[12.5px] text-sealed">
              <ApprovalIcon name="check" className="h-3.5 w-3.5" />
              These lines match the run you&apos;re signing.
            </p>
          </>
        ) : (
          <p className="mt-6 rounded-[14px] bg-surface px-4 py-3 text-[13px] leading-relaxed text-mute">
            The payer shared the total and the number of people, not each line. Ask them for the list if you need to check it.
          </p>
        )}
      </section>

      <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
        <section className="gl-card max-sm:p-5 sm:p-6">
          <h2 className="text-[17px] text-foreground">Your decision</h2>
          <p className="mt-4 flex items-center gap-2.5 text-foreground">
            <span className="tnum break-all text-[34px] font-light leading-none tracking-[-0.02em]">
              {exactAmount(run.total, asset.decimals)}
            </span>
            {asset.logoId && <TokenLogo id={asset.logoId} symbol={asset.symbol} size={22} />}
          </p>
          <p className="mt-2 text-[13px] text-mute">
            {peopleLabel(run.people)} in {asset.symbol}
            {netLabel ? ` on ${netLabel}` : ""}
          </p>

          <div className="mt-5">
            {phase.k === "done" ? (
              <div>
                <p className={`flex items-center gap-2 text-[15px] ${phase.reply.decision === "approve" ? "text-sealed" : "text-foreground"}`}>
                  <ApprovalIcon name={phase.reply.decision === "approve" ? "check" : "x"} className="h-4 w-4" />
                  {phase.reply.decision === "approve" ? "Approved" : "Rejected"}
                </p>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-mute">
                  Send this link back to {shortAddr(run.payer)}. It holds your signature, and nothing was sent anywhere.
                  {phase.reply.decision === "approve" ? ` Good until ${whenLabel(phase.reply.expiresAt * 1000)}.` : ""}
                </p>
                <button type="button" onClick={() => void copyLink(phase.link)} className="btn btn-ink btn-lg btn-block mt-4">
                  <ApprovalIcon name={copied ? "check" : "link"} />
                  {copied ? "Copied" : "Copy reply link"}
                </button>
                <label className="mt-3 block">
                  <span className="sr-only">Reply link</span>
                  <input readOnly value={phase.link} onFocus={(e) => e.currentTarget.select()} className="gl-input h-10 text-[12px] text-mute" />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setPhase({ k: "idle" });
                    setReason("");
                  }}
                  className="btn btn-quiet btn-block mt-2 text-mute"
                >
                  Change my decision
                </button>
              </div>
            ) : demo ? (
              <p className="text-[13px] leading-relaxed text-mute">Leave the demo to approve a run.</p>
            ) : solana || starknet ? (
              <>
                <p className="text-[13px] leading-relaxed text-mute">Approvals are signed with an EVM wallet.</p>
                <button type="button" onClick={() => setNetworkKey(evmKey)} className="btn btn-ink btn-lg btn-block mt-4">
                  Use {netLabel ?? "an EVM network"}
                </button>
              </>
            ) : !isConnected || !address ? (
              <>
                <p className="mb-4 text-[13px] leading-relaxed text-mute">{signInTo("approve or reject this run")} Use the wallet the payer added you with.</p>
                <WalletMenu />
              </>
            ) : isPayer ? (
              <p className="rounded-[14px] bg-surface px-4 py-3 text-[13px] leading-relaxed text-mute">
                This is the wallet that pays this run, so it can&apos;t approve it. Send this link to one of your approvers.
              </p>
            ) : phase.k === "rejecting" || (phase.k === "signing" && phase.decision === "reject") ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void decide("reject");
                }}
              >
                <label className="block">
                  <span className="mb-1.5 block text-[13px] text-mute">Why? The payer sees this.</span>
                  <textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value.slice(0, REASON_MAX))}
                    rows={3}
                    autoFocus
                    maxLength={REASON_MAX}
                    placeholder="The bonus line looks too high"
                    className="gl-input min-h-[88px] resize-none py-2.5 text-[14px] leading-relaxed"
                  />
                </label>
                <p className="tnum mt-1 text-right text-[12px] text-faint">
                  {cleanReason(reason).length} / {REASON_MAX}
                </p>
                <button type="submit" disabled={busy || !cleanReason(reason)} className="btn btn-ink btn-lg btn-block mt-2">
                  {busy ? "Confirm in your wallet…" : "Sign the rejection"}
                </button>
                <button type="button" disabled={busy} onClick={() => setPhase({ k: "idle" })} className="btn btn-quiet btn-block mt-2 text-mute">
                  Back
                </button>
              </form>
            ) : (
              <>
                <button type="button" disabled={busy} onClick={() => void decide("approve")} className="btn btn-ink btn-lg btn-block">
                  {busy ? "Confirm in your wallet…" : "Approve this run"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPhase({ k: "rejecting" })}
                  className="btn btn-quiet btn-block mt-2 text-mute hover:text-foreground"
                >
                  Reject
                </button>
                {phase.k === "failed" && (
                  <p role="alert" className="mt-2.5 text-center text-[12.5px] text-danger">
                    {phase.message}
                  </p>
                )}
                <p className="mt-3 text-center text-[12px] text-mute">Signing as {shortAddr(address)}</p>
              </>
            )}
          </div>

          <p className="mt-5 border-t border-line pt-4 text-[12.5px] leading-relaxed text-mute">
            Signing moves no money and costs nothing. The payer&apos;s Gloam app checks your signature before it pays this run. It is
            not an on-chain approval.
          </p>
        </section>
      </aside>
    </div>
  );
}
