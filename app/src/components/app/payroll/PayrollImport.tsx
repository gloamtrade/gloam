"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";
import type { Address } from "viem";
import { useModalFocus } from "@/hooks/useModalFocus";
import { loadContacts } from "@/lib/contacts";
import type { PayrollBatch } from "@/lib/payroll";
import {
  IMPORT_MAX_ROWS,
  IMPORT_PRESETS,
  addressBook,
  decodeExportFile,
  importTitle,
  isPayableAddress,
  payableFiat,
  payrollListFromImport,
  readPayRun,
  sumDecimals,
  type Fiat,
  type ImportPreset,
  type ImportedRow,
  type PayRun,
} from "@/lib/payrollImport";
import { ScheduleIcon } from "./scheduleUi";

const noopSubscribe = () => () => {};

/** A currency the run can pay in, with what it is: USD, EUR or neither. */
export type ImportAssetOption = { address: Address; symbol: string; fiat: Fiat | null };

/** What the import hands the pay list: the list as text, and what it came from. */
export type ImportedList = { csv: string; title: string; label: string; currency: Fiat; file: string };

const FIAT_NAME: Record<Fiat, string> = { USD: "US dollars", EUR: "euros" };

function people(n: number) {
  return `${n} ${n === 1 ? "person" : "people"}`;
}

/** 1234567.5 as 1,234,567.50: exact, from the decimal string, never through a float. */
function money(v: string): string {
  const [w, f = ""] = v.replace(/^-/, "").split(".");
  const whole = w.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = f.length >= 2 ? f : f.padEnd(2, "0");
  return `${v.startsWith("-") ? "-" : ""}${whole}.${frac}`;
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "·";
}

function short(tag: string) {
  return tag.length > 22 ? `${tag.slice(0, 12)}…${tag.slice(-6)}` : tag;
}

const FROM_LABEL = { file: "from the file", contacts: "from your contacts", "past run": "from a past run", you: "added by you" } as const;

/**
 * Import a pay run from Deel, Gusto, Rippling, Remote or Request Finance.
 * Pick the provider, pick its CSV, then check what was read: who is paid,
 * how much (net pay), where to (a saved Gloam address or a claim link), and
 * what was left out and why. Fix addresses or leave people out, then the list
 * goes into the normal pay list. The file is read here, in the browser, and
 * never sent anywhere.
 */
export function PayrollImport({
  payIn,
  assetOptions,
  pastRuns,
  onSwitchAsset,
  onUse,
  onClose,
}: {
  /** What the run pays now: USD for a dollar stablecoin, EUR for EURC, null for anything else. */
  payIn: Fiat | null;
  assetOptions: ImportAssetOption[];
  /** This network's runs, for addresses paid before. */
  pastRuns: PayrollBatch[];
  onSwitchAsset: (address: Address) => void;
  onUse: (list: ImportedList) => void;
  onClose: () => void;
}) {
  const reduce = useReducedMotion();
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useModalFocus(dialogRef, onClose, { open: mounted });

  const [preset, setPreset] = useState<ImportPreset | null>(null);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [currency, setCurrency] = useState<Fiat | null>(null);
  /** Addresses typed or picked here, by the row's line in the file. */
  const [addresses, setAddresses] = useState<Map<number, string>>(() => new Map());
  const [editing, setEditing] = useState<number | null>(null);
  const [left, setLeft] = useState<Set<number>>(() => new Set());
  const [showSkipped, setShowSkipped] = useState(false);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // read once when the dialog opens: the browser's contacts and this network's runs
  const book = useMemo(() => addressBook(loadContacts(), pastRuns), [pastRuns]);

  const result = useMemo<PayRun | { error: string } | null>(
    () => (preset && file ? readPayRun(file.text, preset, { payIn, currency, book }) : null),
    [preset, file, payIn, currency, book]
  );
  const run = result && !("error" in result) ? result : null;

  const rows = useMemo(
    () =>
      (run?.rows ?? []).map((r) => {
        const typed = addresses.get(r.line);
        const address = typed ?? r.address;
        const error = address.trim() && !isPayableAddress(address) ? (typed !== undefined ? "Not a Gloam address or @name." : r.addressError) : undefined;
        return { ...r, address, addressFrom: typed !== undefined ? ("you" as const) : r.addressFrom, error };
      }),
    [run, addresses]
  );
  const included = rows.filter((r) => !left.has(r.line));
  const total = sumDecimals(included.map((r) => r.amount));
  const direct = included.filter((r) => r.address.trim()).length;
  const badAddress = included.filter((r) => r.error).length;
  const payDates = [...new Set(included.map((r) => r.payDate).filter((d): d is string => Boolean(d)))];

  // the file's other payable currency, when this network has its stablecoin: offer that run instead
  const otherFiat: Fiat | null = run
    ? ((["USD", "EUR"] as const).find((f) => f !== payIn && (countFiat(run, f) > 0)) ?? null)
    : null;
  const switchTo = otherFiat ? assetOptions.find((o) => o.fiat === otherFiat) : undefined;

  const problem = !run
    ? null
    : run.needsCurrency
      ? "Say which currency the file is in."
      : included.length === 0
        ? "No one to pay from this file yet."
        : included.length > IMPORT_MAX_ROWS
          ? `Up to ${IMPORT_MAX_ROWS} people per run. Leave some out, or split the file.`
          : badAddress > 0
            ? `Fix ${badAddress} ${badAddress === 1 ? "address" : "addresses"}, or clear ${badAddress === 1 ? "it" : "them"} for a claim link.`
            : null;

  function pick(p: ImportPreset) {
    setPreset(p);
    setFileError(null);
    fileRef.current?.click();
  }

  async function onFile(f: File | undefined) {
    if (fileRef.current) fileRef.current.value = "";
    if (!f) return;
    setReading(true);
    setFileError(null);
    try {
      const decoded = decodeExportFile(new Uint8Array(await f.arrayBuffer()));
      if ("error" in decoded) {
        setFileError(decoded.error);
        setFile(null);
        return;
      }
      setFile({ name: f.name, text: decoded.text });
      setCurrency(null);
      setAddresses(new Map());
      setLeft(new Set());
      setEditing(null);
      setShowSkipped(false);
    } catch {
      setFileError("Couldn't read this file. Export it again and pick the new one.");
    } finally {
      setReading(false);
    }
  }

  function use() {
    if (!run || !preset || !file || problem || !payIn) return;
    onUse({
      csv: payrollListFromImport(included.map((r) => ({ ...r, address: r.address.trim() }))),
      title: importTitle(preset, payDates),
      label: preset.label,
      currency: payIn,
      file: file.name,
    });
  }

  function setAddress(line: number, value: string) {
    setAddresses((m) => new Map(m).set(line, value));
  }

  function toggle(line: number) {
    setLeft((s) => {
      const next = new Set(s);
      if (next.has(line)) next.delete(line);
      else next.add(line);
      return next;
    });
  }

  if (!mounted) return null;

  const reviewing = Boolean(preset && file && result);
  const symbol = assetOptions.find((o) => o.fiat === payIn)?.symbol;

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-[200] flex items-end justify-center outline-none sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payroll-import-title"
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
        className="relative z-[1] flex max-h-[min(92dvh,820px)] w-full max-w-[600px] flex-col overflow-hidden bg-panel shadow-pop max-sm:rounded-t-[22px] sm:rounded-[24px]"
        initial={reduce ? false : { opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 420, damping: 36 }}
      >
        <header className="flex items-start justify-between gap-4 border-b border-line max-sm:px-5 pb-4 pt-5 sm:px-7 sm:pt-6">
          <div className="min-w-0">
            <p className="t-eyebrow">{preset && reviewing ? `Import from ${preset.label}` : "Import a pay run"}</p>
            <h2
              id="payroll-import-title"
              className="mt-1.5 truncate text-[22px] font-light leading-tight tracking-[-0.012em] text-foreground"
            >
              {reviewing && file ? file.name : "Where is it from?"}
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

        <input
          ref={fileRef}
          type="file"
          accept=".csv,.tsv,.txt,text/csv,text/plain"
          className="hidden"
          onChange={(e) => void onFile(e.target.files?.[0])}
        />

        <div className="min-h-0 flex-1 overflow-y-auto max-sm:px-5 py-5 sm:px-7">
          {!reviewing ? (
            <>
              <p className="text-[13.5px] leading-relaxed text-mute">
                Pick your payroll provider, then its CSV. We take each person&apos;s net pay. The file is read in this
                browser and never uploaded.
              </p>
              <ul className="-mx-2 mt-4 space-y-0.5">
                {IMPORT_PRESETS.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => pick(p)}
                      disabled={reading}
                      className="flex min-h-[56px] w-full items-center gap-3 rounded-[12px] px-2 text-left transition-colors hover:bg-surface disabled:opacity-60"
                    >
                      <span
                        aria-hidden
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface text-[12px] font-medium text-foreground"
                      >
                        {p.label.slice(0, 1)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] text-foreground">{p.label}</span>
                        <span className="mt-0.5 block truncate text-[12.5px] text-mute">{p.report}</span>
                      </span>
                      {reading && preset?.id === p.id ? (
                        <span
                          aria-hidden
                          className="inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-[1.5px] border-current border-t-transparent text-mute motion-reduce:animate-none"
                        />
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
              {fileError && (
                <p role="alert" className="mt-4 flex items-start gap-2 rounded-[12px] bg-warn-soft px-3.5 py-2.5 text-[13px] text-warn">
                  <ScheduleIcon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{fileError}</span>
                </p>
              )}
            </>
          ) : result && "error" in result ? (
            <div>
              <p role="alert" className="flex items-start gap-2 rounded-[12px] bg-warn-soft px-3.5 py-2.5 text-[13px] leading-relaxed text-warn">
                <ScheduleIcon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{result.error}</span>
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" onClick={() => preset && pick(preset)} className="btn btn-ink btn-sm h-10">
                  Choose another file
                </button>
                <button type="button" onClick={() => setFile(null)} className="btn btn-quiet btn-sm h-10">
                  Another provider
                </button>
              </div>
            </div>
          ) : run && preset ? (
            <div className="space-y-5">
              {/* what was read, and from which columns */}
              <div className="rounded-[14px] bg-surface p-4">
                <p className="flex flex-wrap items-baseline gap-x-2 text-foreground">
                  <span className="text-[17px]">{people(included.length)}</span>
                  {payIn && included.length > 0 && (
                    <span className="tnum text-[14px] text-mute">
                      {money(total)} {payIn} net pay
                    </span>
                  )}
                </p>
                <p className="mt-1 text-[12.5px] text-mute">
                  {included.length > 0 ? summaryLine(direct, included.length - direct, payDates) : "Read in this browser. Nothing was uploaded."}
                </p>
                <dl className="mt-3.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 border-t border-line pt-3.5 text-[12.5px]">
                  <dt className="text-mute">Name</dt>
                  <dd className="truncate text-foreground">{run.mapping.name}</dd>
                  <dt className="text-mute">Amount</dt>
                  <dd className="truncate text-foreground">
                    {run.mapping.amount}
                    {run.mapping.notUsed ? <span className="text-mute">, not {run.mapping.notUsed}</span> : null}
                  </dd>
                  <dt className="text-mute">Currency</dt>
                  <dd className="truncate text-foreground">{currencyLine(run, preset, currency)}</dd>
                  {run.mapping.payDate && (
                    <>
                      <dt className="text-mute">Pay date</dt>
                      <dd className="truncate text-foreground">{run.mapping.payDate}</dd>
                    </>
                  )}
                  <dt className="text-mute">Address</dt>
                  <dd className="truncate text-foreground">
                    {run.mapping.address ? `${run.mapping.address}, then saved ones` : "Your contacts and past runs"}
                  </dd>
                </dl>
                {(preset.remark || run.denominations.length > 0) && (
                  <p className="mt-3 text-[12.5px] leading-relaxed text-mute">
                    {preset.remark}
                    {preset.remark && run.denominations.length > 0 ? " " : ""}
                    {run.denominations.length > 0 && `${run.denominations.join(" and ")} amounts are read as ${payIn ?? "their currency"}.`}
                  </p>
                )}
              </div>

              {run.needsCurrency && (
                <div className="rounded-[14px] border border-line p-4">
                  <p className="text-[13.5px] text-foreground">This file doesn&apos;t say its currency.</p>
                  <p className="mt-0.5 text-[12.5px] text-mute">Pick the one it is in. Nothing is converted.</p>
                  <div className="mt-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="The file's currency">
                    {(["USD", "EUR"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        role="radio"
                        aria-checked={currency === f}
                        onClick={() => setCurrency(f)}
                        className="gl-chip"
                      >
                        {FIAT_NAME[f]}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {!payIn && !run.needsCurrency && (
                <p className="flex items-start gap-2 rounded-[12px] bg-warn-soft px-3.5 py-2.5 text-[13px] leading-relaxed text-warn">
                  <ScheduleIcon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>Pay in a dollar stablecoin or EURC to import a pay run.</span>
                </p>
              )}

              {otherFiat && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-line px-4 py-3">
                  <p className="min-w-0 text-[13px] leading-relaxed text-mute">
                    {people(countFiat(run, otherFiat))} in {otherFiat}, left out of {symbol ? `a ${symbol} run` : "this run"}.
                  </p>
                  {switchTo && (
                    <button type="button" onClick={() => onSwitchAsset(switchTo.address)} className="btn btn-ghost btn-sm h-10 shrink-0">
                      Pay those in {switchTo.symbol}
                    </button>
                  )}
                </div>
              )}

              {rows.length > 0 && (
                <ul className="-mx-2 divide-y divide-line" aria-label="People to pay">
                  {rows.map((r) => (
                    <PersonRow
                      key={r.line}
                      row={r}
                      out={left.has(r.line)}
                      editing={editing === r.line}
                      onToggle={() => toggle(r.line)}
                      onEdit={() => setEditing(editing === r.line ? null : r.line)}
                      onAddress={(v) => setAddress(r.line, v)}
                    />
                  ))}
                </ul>
              )}

              {run.skipped.length > 0 && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowSkipped((v) => !v)}
                    aria-expanded={showSkipped}
                    className="btn btn-quiet btn-sm -ml-3 h-10 text-mute hover:text-foreground"
                  >
                    {showSkipped ? "Hide" : "Show"} {run.skipped.length} left out
                  </button>
                  {showSkipped && (
                    <ul className="mt-1 space-y-1.5 text-[12.5px] leading-relaxed">
                      {run.skipped.map((s) => (
                        <li key={`${s.line}-${s.name}`} className="flex gap-2">
                          <span className="tnum shrink-0 text-faint">Line {s.line}</span>
                          <span className="min-w-0 text-mute">
                            <span className="text-foreground">{s.name}</span>: {s.reason}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          ) : null}
        </div>

        <footer className="border-t border-line max-sm:px-5 py-4 sm:px-7">
          {reviewing && problem && run && (
            <p className="mb-3 flex items-start gap-2 text-[13px] text-warn" role="alert">
              <ScheduleIcon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{problem}</span>
            </p>
          )}
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-[12.5px] text-mute">Read here. Nothing is uploaded.</p>
            <div className="flex shrink-0 items-center gap-2">
              {reviewing && (
                <button type="button" onClick={() => setFile(null)} className="btn btn-ghost">
                  Back
                </button>
              )}
              {reviewing && run ? (
                <button type="button" onClick={use} disabled={Boolean(problem) || !payIn} className="btn btn-ink">
                  Use this list
                </button>
              ) : !reviewing ? (
                <button type="button" onClick={onClose} className="btn btn-ghost">
                  Cancel
                </button>
              ) : null}
            </div>
          </div>
        </footer>
      </motion.div>
    </div>,
    document.body
  );
}

function summaryLine(direct: number, links: number, payDates: string[]): string {
  const parts = [
    direct > 0 ? `${direct} to Gloam ${direct === 1 ? "address" : "addresses"}` : "",
    links > 0 ? `${links} by claim ${links === 1 ? "link" : "links"}` : "",
  ].filter(Boolean);
  const date = payDates.length === 1 ? `Pay date ${payDates[0]}.` : payDates.length > 1 ? `${payDates.length} pay dates.` : "";
  return `${parts.join(", ")}.${date ? ` ${date}` : ""}`;
}

/** Readable rows in one payable currency (USDC counts as USD). */
function countFiat(run: PayRun, f: Fiat): number {
  let n = 0;
  for (const [code, count] of Object.entries(run.currencies)) if (payableFiat(code) === f) n += count;
  return n;
}

function currencyLine(run: PayRun, preset: ImportPreset, said: Fiat | null): string {
  switch (run.currencySource) {
    case "column":
      return run.mapping.currency ?? "Currency column";
    case "symbol":
      return "From the amounts";
    case "header":
      return `From ${run.mapping.amount}`;
    case "provider":
      return `${preset.defaultCurrency}, ${preset.label} pays in ${preset.defaultCurrency === "USD" ? "US dollars" : "euros"}`;
    case "you":
      return said ? `${said}, as you said` : "As you said";
    default:
      return "Not in the file";
  }
}

function PersonRow({
  row: r,
  out,
  editing,
  onToggle,
  onEdit,
  onAddress,
}: {
  row: Omit<ImportedRow, "addressFrom"> & { addressFrom: ImportedRow["addressFrom"] | "you"; error?: string };
  out: boolean;
  editing: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onAddress: (v: string) => void;
}) {
  const where = r.address.trim()
    ? `${short(r.address.trim())}${r.addressFrom ? `, ${FROM_LABEL[r.addressFrom]}` : ""}`
    : "Claim link";
  return (
    <li className={`py-2 pl-2 ${out ? "opacity-55" : ""}`}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          role="checkbox"
          aria-checked={!out}
          aria-label={out ? `Put ${r.name} back` : `Leave ${r.name} out`}
          onClick={onToggle}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full"
        >
          <span
            aria-hidden
            className={`grid h-9 w-9 place-items-center rounded-full text-[12px] font-medium tracking-[0.02em] transition-colors ${
              out ? "border border-dashed border-line-strong text-faint" : "bg-surface text-foreground"
            }`}
          >
            {out ? "" : initials(r.name)}
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <p className={`truncate text-[14px] ${out ? "text-mute line-through" : "text-foreground"}`}>{r.name}</p>
          <p className={`mt-0.5 text-[12.5px] ${r.error ? "text-warn" : "truncate text-mute"}`}>
            {r.error ?? where}
          </p>
        </div>
        <span className="tnum shrink-0 text-[14.5px] text-foreground">
          {money(r.amount)} <span className="text-mute">{r.currency}</span>
        </span>
        <button
          type="button"
          onClick={onEdit}
          disabled={out}
          aria-expanded={editing}
          aria-label={`${r.address.trim() ? "Change" : "Add"} the Gloam address for ${r.name}`}
          title={r.address.trim() ? "Change address" : "Add address"}
          className={`grid h-10 w-10 shrink-0 place-items-center rounded-full transition-colors hover:bg-surface hover:text-foreground disabled:invisible ${
            editing ? "bg-surface text-foreground" : "text-mute"
          }`}
        >
          <ScheduleIcon name="pencil" className="h-4 w-4" />
        </button>
      </div>
      {!out && (r.warning || r.candidates?.length) ? (
        <div className="mb-1 mt-1 flex flex-wrap items-center gap-1.5 pl-[52px] pr-2">
          {r.warning && <p className="w-full text-[12px] text-warn">{r.warning}</p>}
          {r.candidates?.map((c) => (
            <button
              key={c.address}
              type="button"
              onClick={() => onAddress(c.address)}
              aria-pressed={r.address === c.address}
              className="gl-chip h-9 text-[12px]"
              title={c.address}
            >
              {short(c.address)}, {c.from === "contacts" ? `contact ${c.label}` : c.label}
            </button>
          ))}
        </div>
      ) : null}
      {!out && editing && (
        <div className="mb-1.5 mt-1 pl-[52px] pr-2">
          <input
            value={r.address}
            onChange={(e) => onAddress(e.target.value)}
            placeholder="gloamr2… or @name, blank for a claim link"
            aria-label={`Gloam address for ${r.name}`}
            spellCheck={false}
            autoFocus
            className="gl-input h-10 text-[13px]"
          />
        </div>
      )}
    </li>
  );
}
