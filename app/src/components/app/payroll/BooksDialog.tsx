"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";
import { useModalFocus } from "@/hooks/useModalFocus";
import { Select } from "@/components/ui/Select";
import type { PayrollBatch } from "@/lib/payroll";
import type { Fiat } from "@/lib/payrollImport";
import {
  BOOKS_PRODUCTS,
  booksFileName,
  formatDay,
  journalForRun,
  quickBooksCsv,
  readBooksSettings,
  writeBooksSettings,
  xeroCsv,
  type BooksProduct,
  type BooksSettings,
  type DateStyle,
} from "@/lib/accountingExport";
import { accountingConnectOn } from "@/lib/accounting/flag";
import {
  booksStatus,
  connectBooks,
  disconnectBooks,
  loadBooksSettingsRaw,
  postToBooks,
  saveBooksSettingsRaw,
  type BooksStatus,
} from "@/lib/accounting/client";
import { ScheduleIcon } from "./scheduleUi";

const noopSubscribe = () => () => {};

const DATE_OPTIONS: { value: DateStyle; label: string }[] = [
  { value: "mdy", label: "12/31/2026" },
  { value: "dmy", label: "31/12/2026" },
  { value: "ymd", label: "2026-12-31" },
];

function download(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function money(cents: string) {
  const [w, f] = cents.split(".");
  return `${w!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
}

/**
 * For your books: a paid run as a journal entry for QuickBooks Online or Xero.
 * Download the file to import, or, with NEXT_PUBLIC_ACCOUNTING_CONNECT on,
 * connect and post it directly. Totals by default; one line per person puts
 * each name and net pay in the books, and says so.
 */
export function BooksDialog({
  batch,
  symbol,
  decimals,
  fiat,
  demo,
  onClose,
}: {
  batch: PayrollBatch;
  symbol: string;
  decimals: number;
  fiat: Fiat | null;
  /** The recording demo: files only, nothing connected or posted. */
  demo: boolean;
  onClose: () => void;
}) {
  const reduce = useReducedMotion();
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocus(dialogRef, onClose, { open: mounted });

  const [product, setProduct] = useState<BooksProduct>("quickbooks");
  const [settings, setSettings] = useState<BooksSettings>(() => readBooksSettings(loadBooksSettingsRaw(), fiat, symbol));
  const connectOn = accountingConnectOn() && !demo;
  const [status, setStatus] = useState<BooksStatus[] | null>(null);
  const [busy, setBusy] = useState<"connect" | "post" | "disconnect" | null>(null);
  const [said, setSaid] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    if (!connectOn) return;
    let live = true;
    booksStatus()
      .then((s) => live && setStatus(s))
      .catch(() => live && setStatus([]));
    return () => {
      live = false;
    };
  }, [connectOn]);

  const accounts = product === "quickbooks" ? settings.quickbooks : settings.xero;
  const journal = useMemo(
    () => journalForRun(batch, { symbol, decimals, fiat, detail: settings.detail, expense: accounts.expense, asset: accounts.asset }),
    [batch, symbol, decimals, fiat, settings.detail, accounts.expense, accounts.asset]
  );
  const ready = !("error" in journal);
  const total = ready ? journal.lines.find((l) => l.side === "credit")!.amount : null;
  const here = status?.find((s) => s.provider === product) ?? null;

  function change(next: BooksSettings) {
    setSettings(next);
    setSaid(null);
    saveBooksSettingsRaw(writeBooksSettings(loadBooksSettingsRaw(), symbol, next));
  }

  function setAccount(field: "expense" | "asset" | "taxRate", value: string) {
    if (product === "quickbooks") {
      if (field === "taxRate") return;
      change({ ...settings, quickbooks: { ...settings.quickbooks, [field]: value } });
    } else {
      change({ ...settings, xero: { ...settings.xero, [field]: value } });
    }
  }

  function save() {
    if (!ready) return;
    const text = product === "quickbooks" ? quickBooksCsv(journal, settings.dateStyle) : xeroCsv(journal, settings.dateStyle, settings.xero.taxRate);
    download(booksFileName(batch, product), text);
  }

  async function run(kind: "connect" | "post" | "disconnect") {
    setBusy(kind);
    setSaid(null);
    try {
      if (kind === "connect") {
        await connectBooks(product);
        return; // the page goes to the provider
      }
      if (kind === "post") {
        if (!ready) return;
        const r = await postToBooks(product, journal);
        setSaid({ tone: "ok", text: r.note });
      } else {
        await disconnectBooks(product);
        setSaid({ tone: "ok", text: `Disconnected. The tokens for ${BOOKS_PRODUCTS[product]} are deleted.` });
        setStatus((s) => s?.map((x) => (x.provider === product ? { ...x, connection: null } : x)) ?? s);
      }
    } catch (e) {
      setSaid({ tone: "warn", text: e instanceof Error ? e.message : "That didn't work. Try again." });
      if (kind === "post") booksStatus().then(setStatus).catch(() => {});
    } finally {
      setBusy((b) => (b === kind ? null : b));
    }
  }

  if (!mounted) return null;

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-[200] flex items-end justify-center outline-none sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="books-title"
    >
      <motion.button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="absolute inset-0 bg-black/40 backdrop-blur-sm"
        aria-label="Close"
        onClick={onClose}
        initial={reduce ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2 }}
      />
      <motion.div
        className="relative z-[1] flex max-h-[min(92dvh,820px)] w-full max-w-[560px] flex-col overflow-hidden bg-panel shadow-pop max-sm:rounded-t-[22px] sm:rounded-[24px]"
        initial={reduce ? false : { opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 420, damping: 36 }}
      >
        <header className="flex items-start justify-between gap-4 border-b border-line max-sm:px-5 pb-4 pt-5 sm:px-7 sm:pt-6">
          <div className="min-w-0">
            <p className="t-eyebrow">For your books</p>
            <h2 id="books-title" className="mt-1.5 truncate text-[22px] font-light leading-tight tracking-[-0.012em] text-foreground">
              {batch.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2 grid h-10 w-10 shrink-0 place-items-center rounded-full text-mute transition-colors hover:bg-surface hover:text-foreground"
          >
            <ScheduleIcon name="x" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto max-sm:px-5 py-5 sm:px-7">
          <p className="text-[13.5px] leading-relaxed text-mute">
            A journal entry for this run: your own record of what you paid. {BOOKS_PRODUCTS[product]} sees whatever goes in
            it, so it holds the total unless you choose a line per person.
          </p>

          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Accounting software">
            {(Object.keys(BOOKS_PRODUCTS) as BooksProduct[]).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={product === p}
                onClick={() => {
                  setProduct(p);
                  setSaid(null);
                }}
                className="gl-chip"
              >
                {BOOKS_PRODUCTS[p]}
              </button>
            ))}
          </div>

          {/* what goes in */}
          <div className="rounded-[14px] bg-surface p-4">
            {ready ? (
              <>
                <p className="flex flex-wrap items-baseline gap-x-2 text-foreground">
                  <span className="tnum text-[17px]">
                    {money(total!)} {journal.currency}
                  </span>
                  <span className="text-[13px] text-mute">
                    net pay, {journal.people} {journal.people === 1 ? "person" : "people"}, {formatDay(journal.date, settings.dateStyle)}
                  </span>
                </p>
                <p className="mt-1 text-[12.5px] text-mute">
                  Debit {accounts.expense || "…"}, credit {accounts.asset || "…"}. Ref {journal.ref}.
                  {journal.rounded ? " Amounts are rounded to the cent." : ""}
                </p>
              </>
            ) : (
              <p className="flex items-start gap-2 text-[13px] text-warn">
                <ScheduleIcon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{journal.error}</span>
              </p>
            )}
          </div>

          <fieldset>
            <legend className="text-[13px] text-foreground">Detail</legend>
            <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Detail">
              {(
                [
                  ["total", "One total"],
                  ["person", "One line per person"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={settings.detail === v}
                  onClick={() => change({ ...settings, detail: v })}
                  className="gl-chip"
                >
                  {label}
                </button>
              ))}
            </div>
            {settings.detail === "person" && (
              <p className="mt-2 text-[12.5px] leading-relaxed text-warn">
                Each person&apos;s name and net pay go into {BOOKS_PRODUCTS[product]}, for anyone with access to your books to see.
              </p>
            )}
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="text-[13px] text-foreground">{product === "quickbooks" ? "Expense account" : "Expense account code"}</span>
              <input
                value={accounts.expense}
                onChange={(e) => setAccount("expense", e.target.value)}
                spellCheck={false}
                maxLength={100}
                className="gl-input mt-1.5 h-11 text-[14px]"
              />
            </label>
            <label className="block">
              <span className="text-[13px] text-foreground">{product === "quickbooks" ? `${symbol} account` : `${symbol} account code`}</span>
              <input
                value={accounts.asset}
                onChange={(e) => setAccount("asset", e.target.value)}
                spellCheck={false}
                maxLength={100}
                className="gl-input mt-1.5 h-11 text-[14px]"
              />
            </label>
            {product === "xero" && (
              <label className="block">
                <span className="text-[13px] text-foreground">Tax rate</span>
                <input
                  value={settings.xero.taxRate}
                  onChange={(e) => setAccount("taxRate", e.target.value)}
                  spellCheck={false}
                  maxLength={100}
                  className="gl-input mt-1.5 h-11 text-[14px]"
                />
              </label>
            )}
            <div className="block">
              <span className="text-[13px] text-foreground">Date format</span>
              <Select
                value={settings.dateStyle}
                onChange={(v) => change({ ...settings, dateStyle: v })}
                options={DATE_OPTIONS}
                label="Date format"
                variant="field"
                className="mt-1.5 h-11 w-full"
              />
            </div>
          </div>
          <p className="-mt-2 text-[12.5px] leading-relaxed text-mute">
            {product === "quickbooks"
              ? `Add the ${symbol} account in QuickBooks once, as an other current asset. Write a sub-account as Parent:Sub.`
              : `Add the ${symbol} account in Xero once, as a current asset with this code. Xero takes no manual journal to a bank account. The tax rate is as named in your Xero settings.`}
          </p>

          {connectOn && (
            <div className="rounded-[14px] border border-line p-4">
              {here?.connection ? (
                <>
                  <p className="text-[13.5px] text-foreground">
                    Connected to {here.connection.orgName}
                    {here.connection.env === "sandbox" ? ", sandbox" : ""}
                  </p>
                  <p className="mt-0.5 text-[12.5px] text-mute">
                    {product === "xero"
                      ? "Posting saves a draft manual journal in Xero for you to post."
                      : "Posting adds the journal entry to QuickBooks."}{" "}
                    Gloam passes it on and keeps no copy.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={() => void run("post")} disabled={!ready || busy !== null} className="btn btn-ink btn-sm h-10">
                      {busy === "post" ? "Posting…" : `Post to ${BOOKS_PRODUCTS[product]}`}
                    </button>
                    <button type="button" onClick={() => void run("disconnect")} disabled={busy !== null} className="btn btn-quiet btn-sm h-10 text-mute">
                      Disconnect
                    </button>
                  </div>
                </>
              ) : here?.ready ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="min-w-0 text-[13px] leading-relaxed text-mute">
                    Or connect {BOOKS_PRODUCTS[product]} and post it from here.
                  </p>
                  <button type="button" onClick={() => void run("connect")} disabled={busy !== null} className="btn btn-ghost btn-sm h-10 shrink-0">
                    {busy === "connect" ? "Opening…" : `Connect ${BOOKS_PRODUCTS[product]}`}
                  </button>
                </div>
              ) : (
                <p className="text-[13px] text-mute">
                  {status === null ? "Checking connections…" : `Connecting ${BOOKS_PRODUCTS[product]} isn't set up here yet. The file works the same.`}
                </p>
              )}
            </div>
          )}

          {said && (
            <p role="status" className={`text-[13px] leading-relaxed ${said.tone === "ok" ? "text-sealed" : "text-warn"}`}>
              {said.text}
            </p>
          )}
        </div>

        <footer className="flex items-center justify-between gap-2 border-t border-line max-sm:px-5 py-4 sm:px-7">
          <button type="button" onClick={onClose} className="btn btn-ghost">
            Close
          </button>
          <button type="button" onClick={save} disabled={!ready} className="btn btn-ink">
            Download for {BOOKS_PRODUCTS[product]}
          </button>
        </footer>
      </motion.div>
    </div>,
    document.body
  );
}
