/**
 * A paid payroll run, for the books: a journal entry that QuickBooks Online or
 * Xero can import from a file, or that the direct connection posts
 * (lib/accounting, behind NEXT_PUBLIC_ACCOUNTING_CONNECT).
 *
 * One entry per run: debit the payroll expense account, credit the account
 * that holds the stablecoin. By default one line each side, for the total.
 * With "one line per person", each person paid gets their own debit line
 * (their name and net pay) and the credit stays one total.
 *
 * What goes in is the employer's own record of what they paid. It never holds
 * a Gloam address, a claim link, a payment code, a private note or a
 * transaction hash. Whoever runs the books (and QuickBooks or Xero) sees what
 * is in it, which is why totals are the default.
 *
 * Only rows that were paid go in. A claim link counts once its payment is in:
 * the money has left the employer's balance then, claimed or not.
 *
 * Amounts are in the run's own currency, never converted: a dollar stablecoin
 * run is in USD, an EURC run in EUR. A run in anything else has no amount in
 * the books' currency, so it is refused.
 *
 * Built in the browser from the run the browser already holds; nothing here
 * sends anything.
 *
 * File formats:
 *  - QuickBooks Online, "Import journal entries" (Intuit help, documented):
 *    Journal No., Journal Date, Account Name, Debits, Credits, Description,
 *    Name. Lines with the same Journal No. make one entry. Sub-accounts are
 *    written "Parent:Sub". The date follows the company's date format.
 *    Name is left blank: QuickBooks wants an existing customer, vendor or
 *    employee there, and the person's name goes in Description instead.
 *  - Xero, "Import a manual journal": *Narration, *Date, Description,
 *    *AccountCode, *TaxRate, *Amount, then two tracking pairs. Debits are
 *    positive and credits negative; up to 300 lines a file. These headings
 *    follow the template Xero offers on its import screen as described by
 *    third-party guides; Xero's own page was not readable here, so they are
 *    the part of this file most worth checking against a fresh template.
 *    Xero takes no manual journal to a bank account, so the stablecoin
 *    account must be a current asset.
 */
import type { PayrollBatch } from "./payroll";
import type { Fiat } from "./payrollImport";

export type BooksProduct = "quickbooks" | "xero";
export type BooksDetail = "total" | "person";
/** How the file writes dates: 12/31/2026, 31/12/2026 or 2026-12-31. */
export type DateStyle = "mdy" | "dmy" | "ymd";

export const BOOKS_PRODUCTS: Record<BooksProduct, string> = { quickbooks: "QuickBooks", xero: "Xero" };

export type JournalLine = {
  /** QuickBooks: the account's name ("Parent:Sub" for a sub-account). Xero: the account's code. */
  account: string;
  side: "debit" | "credit";
  /** Positive, two decimals, a dot: "1234.50". */
  amount: string;
  description: string;
};

export type Journal = {
  /** Journal No. in QuickBooks; also the reference on a posted entry. */
  ref: string;
  /** YYYY-MM-DD, the day the run was paid. */
  date: string;
  narration: string;
  currency: Fiat;
  lines: JournalLine[];
  /** People in it. */
  people: number;
  /** Some amount had more than two decimals and was rounded to the cent. */
  rounded: boolean;
};

export type JournalOptions = {
  symbol: string;
  decimals: number;
  /** What the run's currency is worth in: USD, EUR, or null when it is neither. */
  fiat: Fiat | null;
  detail: BooksDetail;
  expense: string;
  asset: string;
  /** Defaults to the day the last payment was sent (local time). */
  date?: string;
};

/** QuickBooks keeps a Journal No. to 21 characters. */
const REF_MAX = 21;
const NARRATION_MAX = 255;
const DESCRIPTION_MAX = 4000;
const ACCOUNT_MAX = 100;
/** Xero imports up to 300 lines a file; a run is at most 200 people plus one credit. */
export const JOURNAL_MAX_LINES = 300;

function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Raw units to whole cents, rounding half up. Says whether anything was cut. */
function toCents(raw: bigint, decimals: number): { cents: bigint; rounded: boolean } {
  if (decimals <= 2) return { cents: raw * 10n ** BigInt(2 - decimals), rounded: false };
  const unit = 10n ** BigInt(decimals - 2);
  const cents = raw / unit;
  const rest = raw % unit;
  return { cents: rest * 2n >= unit ? cents + 1n : cents, rounded: rest !== 0n };
}

export function centsText(cents: bigint): string {
  const s = cents.toString().padStart(3, "0");
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

/** The run's reference: GLOAM- and the run's number, within QuickBooks' 21 characters. */
export function journalRef(batch: Pick<PayrollBatch, "id">): string {
  const tail = batch.id.replace(/[^A-Za-z0-9]/g, "").replace(/^pr/i, "");
  return `GLOAM-${tail}`.slice(0, REF_MAX);
}

/** The day a run was paid: its last payment's, else the day it was made. */
export function paidDay(batch: Pick<PayrollBatch, "rows" | "createdAt">): string {
  const sent = batch.rows.filter((r) => r.status === "paid" && r.sentAt).map((r) => r.sentAt!);
  return localDay(sent.length ? Math.max(...sent) : batch.createdAt);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

/** Why a run can't go to the books, or null. */
export function journalProblem(batch: Pick<PayrollBatch, "rows">, fiat: Fiat | null, symbol: string): string | null {
  if (!fiat) return `This run paid ${symbol}, which isn't a dollar stablecoin or EURC, so it has no amount in your books' currency.`;
  if (!batch.rows.some((r) => r.status === "paid")) return "No one in this run has been paid yet.";
  return null;
}

/** The run as one balanced journal entry, or why it can't be. */
export function journalForRun(batch: PayrollBatch, opts: JournalOptions): Journal | { error: string } {
  const problem = journalProblem(batch, opts.fiat, opts.symbol);
  if (problem) return { error: problem };
  const expense = oneLine(opts.expense).slice(0, ACCOUNT_MAX);
  const asset = oneLine(opts.asset).slice(0, ACCOUNT_MAX);
  if (!expense || !asset) return { error: "Name both accounts." };
  if (expense.toLowerCase() === asset.toLowerCase()) return { error: "The two accounts must be different." };
  const date = opts.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date) ? opts.date : paidDay(batch);

  const paid = batch.rows.filter((r) => r.status === "paid");
  const people = paid.length;
  const title = oneLine(batch.title) || "Payroll";
  const narration = clip(`${title}: net pay, ${people} ${people === 1 ? "person" : "people"}, paid in ${opts.symbol} with Gloam`, NARRATION_MAX);
  let rounded = false;
  const lines: JournalLine[] = [];
  let total: bigint;
  if (opts.detail === "person") {
    total = 0n;
    for (const r of paid) {
      const c = toCents(BigInt(r.amount), opts.decimals);
      rounded ||= c.rounded;
      if (c.cents === 0n) continue;
      total += c.cents;
      lines.push({
        account: expense,
        side: "debit",
        amount: centsText(c.cents),
        description: clip(`Net pay, ${oneLine(r.name) || "unnamed"}`, DESCRIPTION_MAX),
      });
    }
  } else {
    const c = toCents(
      paid.reduce((s, r) => s + BigInt(r.amount), 0n),
      opts.decimals
    );
    rounded = c.rounded;
    total = c.cents;
    lines.push({ account: expense, side: "debit", amount: centsText(total), description: narration });
  }
  if (total === 0n) return { error: "This run paid less than a cent." };
  lines.push({ account: asset, side: "credit", amount: centsText(total), description: narration });
  return { ref: journalRef(batch), date, narration, currency: opts.fiat!, lines, people, rounded };
}

// ------------------------------------------------------------------ files

/** A cell for a spreadsheet: anything that could run as a formula reads as text. */
function csvCell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A number cell: left as it is, so "-1234.50" stays a number. */
const num = (v: string) => v;

export function formatDay(day: string, style: DateStyle): string {
  const [y, m, d] = day.split("-");
  if (style === "mdy") return `${m}/${d}/${y}`;
  if (style === "dmy") return `${d}/${m}/${y}`;
  return day;
}

export const QUICKBOOKS_HEADER = ["Journal No.", "Journal Date", "Account Name", "Debits", "Credits", "Description", "Name"];

export function quickBooksCsv(j: Journal, style: DateStyle): string {
  const date = formatDay(j.date, style);
  const rows = j.lines.map((l) =>
    [
      csvCell(j.ref),
      csvCell(date),
      csvCell(l.account),
      num(l.side === "debit" ? l.amount : ""),
      num(l.side === "credit" ? l.amount : ""),
      csvCell(l.description),
      "",
    ].join(",")
  );
  return [QUICKBOOKS_HEADER.join(","), ...rows].join("\r\n") + "\r\n";
}

export const XERO_HEADER = [
  "*Narration",
  "*Date",
  "Description",
  "*AccountCode",
  "*TaxRate",
  "*Amount",
  "TrackingName1",
  "TrackingOption1",
  "TrackingName2",
  "TrackingOption2",
];

export function xeroCsv(j: Journal, style: DateStyle, taxRate: string): string {
  const date = formatDay(j.date, style);
  const tax = oneLine(taxRate);
  const rows = j.lines.map((l) =>
    [
      csvCell(j.narration),
      csvCell(date),
      csvCell(l.description),
      csvCell(l.account),
      csvCell(tax),
      num(l.side === "debit" ? l.amount : `-${l.amount}`),
      "",
      "",
      "",
      "",
    ].join(",")
  );
  return [XERO_HEADER.join(","), ...rows].join("\r\n") + "\r\n";
}

export function booksFileName(batch: Pick<PayrollBatch, "title">, product: BooksProduct): string {
  const slug =
    oneLine(batch.title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "payroll";
  return `${slug}-${product}.csv`;
}

// ------------------------------------------------------------------ settings

export type BooksSettings = {
  detail: BooksDetail;
  dateStyle: DateStyle;
  quickbooks: { expense: string; asset: string };
  xero: { expense: string; asset: string; taxRate: string };
};

/** A Xero account code: up to 10 letters and digits. */
function codeFor(symbol: string): string {
  return symbol.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10) || "STABLE";
}

/**
 * Defaults: QuickBooks' own "Payroll Expenses" and Xero's 477 (Wages and
 * Salaries in its standard charts), and an account for the stablecoin named
 * after it, which the person adds once. Dates as the books' region writes
 * them, guessed from the currency; both can be changed.
 */
export function defaultBooksSettings(fiat: Fiat | null, symbol: string): BooksSettings {
  return {
    detail: "total",
    dateStyle: fiat === "EUR" ? "dmy" : "mdy",
    quickbooks: { expense: "Payroll Expenses", asset: `${symbol} (Gloam)` },
    xero: { expense: "477", asset: codeFor(symbol), taxRate: fiat === "EUR" ? "No VAT" : "Tax Exempt" },
  };
}

type Saved = {
  detail?: BooksDetail;
  dateStyle?: DateStyle;
  quickbooks?: { expense?: string };
  xero?: { expense?: string; taxRate?: string };
  /** The stablecoin's account, per symbol: a USDC run and a USDG run may go to two accounts. */
  assets?: Record<string, { quickbooks?: string; xero?: string }>;
};

const DETAILS = new Set<BooksDetail>(["total", "person"]);
const STYLES = new Set<DateStyle>(["mdy", "dmy", "ymd"]);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.slice(0, ACCOUNT_MAX) : undefined);

/** Saved settings over the defaults. `raw` is what was kept (JSON), or null. */
export function readBooksSettings(raw: string | null, fiat: Fiat | null, symbol: string): BooksSettings {
  const d = defaultBooksSettings(fiat, symbol);
  let s: Saved = {};
  try {
    s = raw ? (JSON.parse(raw) as Saved) : {};
  } catch {
    s = {};
  }
  if (!s || typeof s !== "object") s = {};
  const a = s.assets?.[symbol] ?? {};
  return {
    detail: s.detail && DETAILS.has(s.detail) ? s.detail : d.detail,
    dateStyle: s.dateStyle && STYLES.has(s.dateStyle) ? s.dateStyle : d.dateStyle,
    quickbooks: { expense: str(s.quickbooks?.expense) ?? d.quickbooks.expense, asset: str(a.quickbooks) ?? d.quickbooks.asset },
    xero: {
      expense: str(s.xero?.expense) ?? d.xero.expense,
      asset: str(a.xero) ?? d.xero.asset,
      taxRate: str(s.xero?.taxRate) ?? d.xero.taxRate,
    },
  };
}

/** What to keep after a change, merged into what was kept. */
export function writeBooksSettings(raw: string | null, symbol: string, next: BooksSettings): string {
  let s: Saved = {};
  try {
    s = raw ? (JSON.parse(raw) as Saved) : {};
  } catch {
    s = {};
  }
  if (!s || typeof s !== "object") s = {};
  const assets = { ...(s.assets ?? {}), [symbol]: { quickbooks: next.quickbooks.asset, xero: next.xero.asset } };
  // a few currencies at most; keep the newest 20 so it never grows
  const names = Object.keys(assets).slice(-20);
  const out: Saved = {
    detail: next.detail,
    dateStyle: next.dateStyle,
    quickbooks: { expense: next.quickbooks.expense },
    xero: { expense: next.xero.expense, taxRate: next.xero.taxRate },
    assets: Object.fromEntries(names.map((n) => [n, assets[n]!])),
  };
  return JSON.stringify(out);
}
