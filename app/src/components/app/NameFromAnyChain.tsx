"use client";

/**
 * Get a name without leaving this network (lib/namesAnyChain): a quote in a
 * token held here, paid privately from this balance to Gloam's names desk with
 * the quote's id in the payment's private note. The desk registers the name on
 * Robinhood Chain and refunds the payment if it can't within 15 minutes. Only
 * shown while NEXT_PUBLIC_NAMES_ANY_CHAIN is on.
 *
 * Paying opens Pay filled in (a payment request to the desk's Gloam address),
 * so the payment goes through the same private send as any other. The quote's
 * id is kept in this browser for this account, so its progress shows here after.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import type { GloamNetwork } from "@/lib/networks";
import { buildPaymentRequestLink, requestAssetsFor } from "@/lib/paymentRequest";
import { scopedKey } from "@/lib/accountSlot";
import { nameQuoteDone, nameQuoteStateText, type NameQuoteView } from "@/lib/namesAnyChain";
import { tokenText } from "@/lib/namesQuote";
import { Select } from "@/components/ui/Select";
import { BusyLabel } from "@/components/ui/Spinner";

const PENDING_KEY = "gloam.names.quote.v1";
const POLL_MS = 6_000;

type Pending = { id: string; name: string };

function readPending(): Pending | null {
  try {
    const k = scopedKey(PENDING_KEY);
    const raw = k ? window.localStorage.getItem(k) : null;
    const p = raw ? (JSON.parse(raw) as Pending) : null;
    return p && typeof p.id === "string" && typeof p.name === "string" ? p : null;
  } catch {
    return null;
  }
}

function writePending(p: Pending | null) {
  try {
    const k = scopedKey(PENDING_KEY);
    if (!k) return;
    if (p) window.localStorage.setItem(k, JSON.stringify(p));
    else window.localStorage.removeItem(k);
  } catch {
    /* full or blocked: the quote still lands, it just won't show here */
  }
}

async function fetchQuote(id: string): Promise<NameQuoteView | null> {
  const res = await fetch(`/api/names/quote?id=${encodeURIComponent(id)}`, { cache: "no-store" });
  if (res.status === 404) return null;
  const j = (await res.json().catch(() => null)) as { ok?: boolean; quote?: NameQuoteView } | null;
  if (!res.ok || !j?.quote) throw new Error("unavailable");
  return j.quote;
}

/** The quote this browser is waiting on for this account, with its progress. Null when there is none. */
export function PendingNameQuote({ onLanded }: { onLanded: (name: string) => void }) {
  // shown only after the card has read this browser's names, so never on the server
  const [pending, setPending] = useState<Pending | null>(() => (typeof window === "undefined" ? null : readPending()));
  const [quote, setQuote] = useState<NameQuoteView | null>(null);
  // read through a ref, so a new callback each render never restarts the polling
  const landed = useRef(onLanded);
  useEffect(() => {
    landed.current = onLanded;
  }, [onLanded]);
  useEffect(() => {
    if (!pending) return;
    let stop = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const q = await fetchQuote(pending.id);
        if (stop) return;
        if (!q) {
          writePending(null);
          setPending(null);
          return;
        }
        setQuote(q);
        if (q.state === "registered") landed.current(q.name);
        if (nameQuoteDone(q.state)) return;
      } catch {
        /* try again on the next tick */
      }
      if (!stop) timer = window.setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [pending]);

  if (!pending || !quote) return null;
  const done = nameQuoteDone(quote.state);
  return (
    <div className="mt-3 rounded-[16px] border border-line p-[16px]">
      <p className="text-[14px] text-foreground">@{quote.name}</p>
      <p aria-live="polite" className="mt-1 text-[12.5px] leading-relaxed text-mute">
        {nameQuoteStateText(quote.state, quote.name)}
      </p>
      {quote.state === "held" && <p className="mt-1 text-[12px] text-mute">Quote {quote.id}</p>}
      {done && (
        <button
          type="button"
          onClick={() => {
            writePending(null);
            setPending(null);
          }}
          className="btn btn-ghost btn-sm mt-3"
        >
          Done
        </button>
      )}
    </div>
  );
}

/** "Pay privately on <network>": shown in the name card when the wallet is not on Robinhood Chain. */
export function NameFromAnyChain({
  name,
  years,
  tag,
  holder,
  network,
}: {
  name: string;
  years: number;
  tag: string;
  holder: Address | undefined;
  network: GloamNetwork;
}) {
  const assets = useMemo(() => requestAssetsFor(network.key).filter((a) => !a.peg), [network.key]);
  const [asset, setAsset] = useState<string>(assets[0]?.address ?? "");
  const chosen = assets.find((a) => a.address === asset) ?? assets[0];
  // a quote, and the error, belong to one name, length, network and token: another starts over
  const ask = `${name}:${years}:${network.chainId}:${chosen?.address ?? ""}`;
  const [got, setGot] = useState<{ ask: string; quote: NameQuoteView | null; error: string | null } | null>(null);
  const quote = got?.ask === ask ? got.quote : null;
  const error = got?.ask === ask ? got.error : null;
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!quote) return;
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, [quote]);

  if (!chosen || !holder) return null;
  const expired = quote !== null && now > quote.expiresAt;

  async function getQuote(token: NonNullable<typeof chosen>) {
    const asked = ask;
    setBusy(true);
    setGot({ ask: asked, quote: null, error: null });
    try {
      const res = await fetch("/api/names/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, years, tag, holder, chainId: network.chainId, asset: token.address }),
      });
      const j = (await res.json().catch(() => null)) as { ok?: boolean; quote?: NameQuoteView; error?: string } | null;
      if (!res.ok || !j?.quote) throw new Error(j?.error ?? "Could not get a price right now. Try again shortly.");
      setNow(Date.now());
      setGot({ ask: asked, quote: j.quote, error: null });
    } catch (e) {
      setGot({ ask: asked, quote: null, error: e instanceof Error ? e.message : "Could not get a price right now. Try again shortly." });
    } finally {
      setBusy(false);
    }
  }

  function pay(q: NameQuoteView, token: NonNullable<typeof chosen>) {
    writePending({ id: q.id, name: q.name });
    const link = buildPaymentRequestLink(
      { to: q.payTo, network: network.key, asset: token, amount: tokenText(BigInt(q.amountWei), q.decimals, q.decimals), note: q.note },
      window.location.origin
    );
    window.location.assign(link);
  }

  const minutes = quote ? Math.max(0, Math.ceil((quote.expiresAt - now) / 60_000)) : 0;
  return (
    <div className="mt-4 border-t border-line pt-4">
      <p className="text-[13px] text-foreground">Or pay privately on {network.label}</p>
      <p className="mt-0.5 text-[12.5px] leading-relaxed text-mute">
        Pay from your private balance here. Gloam registers @{name} on Robinhood Chain for you, or sends the payment back
        within 15 minutes.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Select
          variant="pill"
          label="Pay with"
          value={chosen.address}
          disabled={busy}
          onChange={(v) => setAsset(v)}
          options={assets.map((a) => ({ value: a.address, label: a.symbol }))}
        />
        {!quote || expired ? (
          <button type="button" disabled={busy} aria-busy={busy} onClick={() => void getQuote(chosen)} className="btn btn-ghost">
            <BusyLabel busy={busy} busyText="Getting a price">
              {expired ? "Get a new price" : "Get a price"}
            </BusyLabel>
          </button>
        ) : (
          <button type="button" onClick={() => pay(quote, chosen)} className="btn btn-ink">
            Pay {tokenText(BigInt(quote.amountWei), quote.decimals)} {quote.symbol} privately
          </button>
        )}
      </div>
      {quote && !expired && (
        <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
          {BigInt(quote.feeWei) > 0n ? `Includes a ${tokenText(BigInt(quote.feeWei), quote.decimals)} ${quote.symbol} app fee. ` : ""}
          This price holds for {minutes === 1 ? "a minute" : `${minutes} minutes`}. Keep the note as it is: it tells Gloam
          which name the payment is for.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
