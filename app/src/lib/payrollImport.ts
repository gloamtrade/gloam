/**
 * Pay-run import: read the CSV a payroll provider exports (Deel, Gusto,
 * Rippling, Remote, Request Finance) and turn it into the payroll list
 * (name, gloam_address, amount, note) that lib/payroll reads.
 *
 * Everything here runs in the browser, on the file the person picked. Nothing
 * is sent anywhere: no fetch, no upload, no logging of names or amounts
 * (scripts/selftest-payroll-import.mts checks this file never calls fetch).
 *
 * What is read from each row:
 *   - the person's name (a full name column, or first and last name)
 *   - their NET pay, the money they actually get. Gross pay is recognised only
 *     so it is never taken for the amount.
 *   - the currency, from a currency column, the amount's own symbol, a header
 *     like "Net pay (EUR)", or the provider's only currency (Gusto). A file that
 *     names none is not guessed: the person says which it is.
 *   - the pay date, shown and put in each person's private note.
 *
 * Currency is never converted. Gloam pays dollar stablecoins and EURC, so a
 * row in USD is paid in the dollar stablecoin the run uses, a row in EUR in
 * EURC, and every other currency is left out with a line saying why.
 *
 * Who gets paid where: an address from the file itself (a "Gloam address"
 * custom column), else the browser's saved contacts, else a past run on this
 * network, matched by exact name (case, accents, spacing and "Last, First"
 * order aside). Never a fuzzy match: paying the wrong person is worse than a
 * claim link. Two different saved addresses for one name are not picked
 * between; the row asks. Anyone without an address gets a claim link, as
 * a typed list does.
 *
 * Export formats: what each provider's help pages document is marked
 * "documented"; every column name we could not confirm from a public page is
 * marked "guess" in the presets below. Matching is by header name, case and
 * spacing aside, so a renamed or reordered column still reads if any of its
 * names fits.
 */
import type { PayrollBatch } from "./payroll";
import { isValidReceiveTag } from "./receiveTag";
import { nameFromPayInput } from "./gloamNames";

/** The two currencies Gloam pays: dollars (in a dollar stablecoin) and euros (in EURC). */
export type Fiat = "USD" | "EUR";

/** The same cap as a typed list (lib/payroll PAYROLL_MAX_ROWS). Kept here so this file stays light. */
export const IMPORT_MAX_ROWS = 200;

/** A file bigger than this is not a pay run: refused before it is read. */
export const IMPORT_MAX_BYTES = 2_000_000;

export type ImportProviderId = "deel" | "gusto" | "rippling" | "remote" | "request";

export type ImportPreset = {
  id: ImportProviderId;
  label: string;
  /** Which export to pick in the provider, shown in the picker. */
  report: string;
  /** Header names per field, most specific first. Compared lowercased, with _ - * and extra spaces dropped. */
  columns: {
    name: string[];
    first: string[];
    last: string[];
    net: string[];
    /** Recognised so it is never used as the amount (and named when net is missing). */
    gross: string[];
    currency: string[];
    payDate: string[];
    email: string[];
    status: string[];
  };
  /** The one currency this provider pays in, when the file has no currency column. */
  defaultCurrency?: Fiat;
  /** A line shown with the mapping, when the provider's numbers need it. */
  remark?: string;
  /** Rows whose status says they are not to be paid (already paid, cancelled), with the line shown. */
  skipStatus?: { match: RegExp; reason: string }[];
};

// Shared by every preset: a custom field some teams add for the Gloam address.
const GLOAM_COLUMNS = ["gloam address", "gloam_address", "gloam", "gloam name", "gloam id"];
const FIRST = ["first name", "legal first name", "employee first name", "given name"];
const LAST = ["last name", "legal last name", "employee last name", "family name", "surname"];

export const IMPORT_PRESETS: readonly ImportPreset[] = [
  {
    id: "deel",
    label: "Deel",
    report: "The gross-to-net report of a pay run, as CSV",
    columns: {
      // documented: Deel's gross-to-net CSV (GET /rest/v2/gp/reports/{id}/gross_to_net/csv) reads
      // "employee_id,employee_name,gross_pay,net_pay,currency" in the one example we found, which
      // comes from a third-party connector page, not Deel's own docs. The dashboard's spaced,
      // capitalised names ("Employee Name", "Net Pay") are a guess.
      name: ["employee_name", "employee name", "worker name", "contractor name", "full name", "name"],
      first: FIRST,
      last: LAST,
      // guess: "payment amount" / "amount" for a contractor payments export, where nothing is
      // withheld, so the amount is what the person gets. Only read when no net column exists.
      net: ["net_pay", "net pay", "net salary", "net amount", "payment amount", "amount"],
      gross: ["gross_pay", "gross pay", "gross salary", "gross amount", "total cost", "total employer cost"],
      // guess: Deel's report takes a ?currency= to convert; an export in the pay currency names it here
      currency: ["currency", "pay currency", "payment currency", "salary currency", "currency code"],
      // guess
      payDate: ["pay_date", "pay date", "payment date", "payout date", "payroll date", "pay period end", "period end"],
      // documented in Deel's blog (work and personal email in the payroll report)
      email: ["work email", "email", "personal email"],
      status: [],
    },
  },
  {
    id: "gusto",
    label: "Gusto",
    report: "Reports, Payroll journal, as CSV, with Net pay",
    columns: {
      // documented: Gusto's report fields include "First name", "Last name", "Full name",
      // "Check date", "Gross earnings", "Net pay", "Check amount" and "Gusto employee ID".
      // The exact header row of a payroll journal CSV is a guess built from those names.
      name: ["full name", "employee name", "employee", "contractor name", "contractor", "name"],
      first: FIRST,
      last: LAST,
      net: ["net pay", "net amount"],
      gross: ["gross earnings", "gross pay", "gross wages"],
      currency: ["currency"],
      payDate: ["check date", "pay date", "payment date"],
      email: ["work email", "personal email", "email"],
      status: [],
    },
    // Gusto runs US payroll, paid in US dollars.
    defaultCurrency: "USD",
  },
  {
    id: "rippling",
    label: "Rippling",
    report: "The pay run's payroll register, as CSV",
    columns: {
      // guess: Rippling's help pages sit behind a sign-in, so every name here is a guess
      // from its report builder's usual wording. A register may start with title lines,
      // and ends with a totals row (third-party extraction guides say so); both are skipped.
      name: ["employee name", "employee", "full name", "legal name", "display name", "worker", "name"],
      first: FIRST,
      last: LAST,
      net: ["net pay", "net amount", "net"],
      gross: ["gross pay", "gross earnings", "gross"],
      currency: ["currency", "pay currency"],
      payDate: ["check date", "pay date", "payment date", "pay run date"],
      email: ["work email", "email"],
      status: [],
    },
  },
  {
    id: "remote",
    label: "Remote",
    report: "Payroll reports, Gross to net, as CSV",
    columns: {
      // documented: Remote's gross-to-net report has "Base Salary", "Net Pay" and
      // "Total Payroll Cost" (support.remote.com), downloadable as CSV or XLSX.
      // Its name, currency and date columns are not documented: guess.
      name: ["employee name", "employee", "full name", "team member", "name"],
      first: FIRST,
      last: LAST,
      net: ["net pay", "net salary"],
      gross: ["gross pay", "gross salary", "base salary", "total payroll cost"],
      // documented: Remote's payroll reports show the customer's billing currency, at the
      // invoice's FX rate. A billing currency column wins over a local one (guess on names).
      currency: ["billing currency", "currency"],
      payDate: ["pay date", "payment date", "payroll date", "period end", "payroll period"],
      email: ["work email", "email"],
      status: [],
    },
    remark: "Remote's reports show amounts in your billing currency, at the rate on its invoice.",
  },
  {
    id: "request",
    label: "Request Finance",
    report: "Your payroll or bills list, Download CSV",
    columns: {
      // guess, all of it: Request Finance's help center refuses automated readers. Its
      // documented exports are optimised for Xero ("*ContactName", "*UnitAmount", "Currency")
      // and QuickBooks ("BillNo", "Supplier"); those names are here too. Request pays
      // contractors and salaries in full, so the amount is what the person gets.
      name: ["recipient name", "employee name", "payee name", "payee", "seller name", "contactname", "supplier", "vendor", "full name", "name"],
      first: FIRST,
      last: LAST,
      net: ["net amount", "amount", "invoice amount", "unitamount", "line amount", "lineamount", "amount due", "total amount"],
      gross: ["gross amount"],
      // guess: an invoice is denominated in one currency and may be paid in a token; the
      // denomination is what the amount is in, so it wins.
      currency: ["invoice currency", "denomination", "currency", "payment currency"],
      payDate: ["payment date", "paid at", "due date", "duedate", "invoice date", "invoicedate", "date"],
      email: ["recipient email", "seller email", "emailaddress", "email"],
      status: ["status"],
    },
    skipStatus: [
      { match: /\bpaid\b|\bsettled\b/i, reason: "Already paid in Request Finance, so it is left out." },
      { match: /cancel|reject|declin|void|archiv/i, reason: "Cancelled or rejected in Request Finance, so it is left out." },
    ],
  },
];

export function presetFor(id: ImportProviderId): ImportPreset {
  return IMPORT_PRESETS.find((p) => p.id === id)!;
}

// ------------------------------------------------------------------ the file

/**
 * The file's text: UTF-8 (with or without a byte order mark) or UTF-16 (what
 * Excel's "Unicode text" saves). An Excel workbook or anything too big is
 * refused with the line to show.
 */
export function decodeExportFile(bytes: Uint8Array): { text: string } | { error: string } {
  if (bytes.length > IMPORT_MAX_BYTES) return { error: "This file is too big for a pay run. Export one pay run at a time." };
  // .xlsx and .ods are zip files
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return { error: "This is a spreadsheet file. Export the report as CSV, or save it as CSV, then import that." };
  }
  // the old .xls
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    return { error: "This is an Excel file. Export the report as CSV, or save it as CSV, then import that." };
  }
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le").decode(bytes.subarray(2));
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder("utf-16be").decode(bytes.subarray(2));
  else text = new TextDecoder("utf-8").decode(bytes);
  return { text: text.replace(/^﻿/, "") };
}

const DELIMITERS = [",", ";", "\t"] as const;
type Delimiter = (typeof DELIMITERS)[number];

/** Delimiters outside quotes on one line. */
function countOutsideQuotes(line: string, d: string): number {
  let n = 0;
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === d) n++;
  }
  return n;
}

/**
 * The file's delimiter: the one the most lines split on, among the first
 * lines that split at all (a report's title lines don't). Comma wins a tie.
 */
function detectDelimiter(text: string): Delimiter {
  const lines = text.split(/\r\n|\n|\r/).filter((l) => l.trim()).slice(0, 30);
  let best: Delimiter = ",";
  let bestScore = -1;
  for (const d of DELIMITERS) {
    const counts = lines.map((l) => countOutsideQuotes(l, d)).filter((c) => c > 0);
    // lines that split, weighted by how many cells they make
    const score = counts.length * 1000 + counts.reduce((s, c) => s + c, 0);
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

/**
 * A CSV file as records of cells (RFC 4180): a quoted cell may hold the
 * delimiter, doubled quotes and line breaks. Each record keeps the line it
 * starts on. A quote that never closes is reported, not guessed around.
 */
export function readCsvRecords(text: string): { records: { line: number; cells: string[] }[]; delimiter: Delimiter; error: string | null } {
  const src = text.replace(/^﻿/, "");
  const delimiter = detectDelimiter(src);
  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cur = "";
  let quoted = false;
  let atCellStart = true;
  let line = 1;
  let recordLine = 1;
  const endCell = () => {
    cells.push(cur.trim());
    cur = "";
    atCellStart = true;
  };
  const endRecord = () => {
    endCell();
    if (cells.some((c) => c.length > 0)) records.push({ line: recordLine, cells });
    cells = [];
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === "\n" || (ch === "\r" && src[i + 1] !== "\n")) line++;
        cur += ch === "\r" ? "" : ch;
      }
      continue;
    }
    if (ch === '"' && atCellStart && !cur.trim()) {
      quoted = true;
      cur = "";
      atCellStart = false;
    } else if (ch === delimiter) {
      endCell();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRecord();
      line++;
      recordLine = line;
    } else {
      cur += ch;
      if (ch.trim()) atCellStart = false;
    }
  }
  if (quoted) return { records, delimiter, error: `A quoted cell that starts on line ${recordLine} never closes. Check the file, or export it again.` };
  endRecord();
  return { records, delimiter, error: null };
}

// ------------------------------------------------------------------ headers

/** A header as compared: lowercase, no *, _ or -, single spaces, no "(USD)" tail. */
function headerKey(h: string): string {
  return h
    .replace(/^﻿/, "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[*_\-:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A currency written in a header, like "Net pay (EUR)". */
function headerCurrency(h: string): string | null {
  const m = /\(\s*([A-Za-z0-9.]{3,7})\s*\)/.exec(h);
  if (!m) return null;
  const code = m[1]!.toUpperCase();
  return /^[A-Z]{3}$/.test(code) || STABLE_DENOMINATIONS[code] ? code : null;
}

function findColumn(header: string[], names: string[]): number {
  const keys = header.map(headerKey);
  for (const n of names) {
    const i = keys.indexOf(headerKey(n));
    if (i >= 0) return i;
  }
  return -1;
}

type Columns = {
  name: number;
  first: number;
  last: number;
  net: number;
  gross: number;
  currency: number;
  payDate: number;
  email: number;
  status: number;
  gloam: number;
};

function columnsOf(header: string[], p: ImportPreset): Columns {
  const c = p.columns;
  return {
    name: findColumn(header, c.name),
    first: findColumn(header, c.first),
    last: findColumn(header, c.last),
    net: findColumn(header, c.net),
    gross: findColumn(header, c.gross),
    currency: findColumn(header, c.currency),
    payDate: findColumn(header, c.payDate),
    email: findColumn(header, c.email),
    status: c.status.length ? findColumn(header, c.status) : -1,
    gloam: findColumn(header, GLOAM_COLUMNS),
  };
}

/** The index of a record's last cell with text (a trailing comma is not a cell). */
function lastFilled(cells: string[]): number {
  for (let i = cells.length - 1; i >= 0; i--) if (cells[i]!.trim()) return i;
  return -1;
}

const hasName = (c: Columns) => c.name >= 0 || (c.first >= 0 && c.last >= 0);

// ------------------------------------------------------------------ money

/** Symbols an amount may carry, and the currency each one names. "$" alone is any dollar. */
const SYMBOLS: [string, string][] = [
  ["US$", "USD"],
  ["€", "EUR"],
  ["£", "GBP"],
  ["¥", "JPY"],
  ["₦", "NGN"],
  ["₹", "INR"],
  ["$", "$"],
];

/** Stablecoins a denomination may be written in, read as the money they track. Shown in the mapping. */
const STABLE_DENOMINATIONS: Record<string, Fiat> = {
  USDC: "USD",
  "USDC.E": "USD",
  USDT: "USD",
  USDT0: "USD",
  USDG: "USD",
  PYUSD: "USD",
  PATHUSD: "USD",
  EURC: "EUR",
};

/** A currency as written ("usd", "US Dollar", "EURC") as a code, or "" when there is none. */
export function currencyCode(raw: string): string {
  const s = raw.trim().toUpperCase();
  if (!s) return "";
  if (STABLE_DENOMINATIONS[s]) return s;
  if (/^[A-Z]{3}$/.test(s)) return s;
  if (/^(US\s*DOLLARS?|DOLLARS?)$/.test(s)) return "USD";
  if (/^EUROS?$/.test(s)) return "EUR";
  for (const [sym, code] of SYMBOLS) if (s === sym.toUpperCase()) return code;
  return s.slice(0, 12);
}

/** What a code is paid as: USD or EUR, or null for a currency Gloam does not pay. */
export function payableFiat(code: string): Fiat | null {
  if (code === "USD" || code === "EUR") return code;
  return STABLE_DENOMINATIONS[code] ?? null;
}

type Money = { digits: string; negative: boolean; symbol: string | null } | { error: string };

/** An amount cell split into its digits, its sign and any currency written on it. */
function moneyParts(raw: string): Money | null {
  let s = raw.replace(/[\s  ']/g, "");
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  } else if (s.endsWith("-")) {
    negative = true;
    s = s.slice(0, -1);
  }
  let symbol: string | null = null;
  const code = /^([A-Za-z]{3})(?=[\d.,])|(?<=[\d.,])([A-Za-z]{3})$/.exec(s);
  if (code) {
    symbol = code[0].toUpperCase();
    s = s.replace(code[0], "");
  }
  for (const [sym, c] of SYMBOLS) {
    if (s.startsWith(sym) || s.endsWith(sym)) {
      symbol = symbol ?? c;
      s = s.startsWith(sym) ? s.slice(sym.length) : s.slice(0, -sym.length);
      break;
    }
  }
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return { error: raw.trim() };
  return { digits: s, negative, symbol };
}

type Locale = "dot" | "comma";

/** The decimal mark an amount shows on its own, or null when it could be either (1,250 or 1.250). */
function decimalMarkOf(digits: string): Locale | null {
  const dot = digits.lastIndexOf(".");
  const comma = digits.lastIndexOf(",");
  if (dot >= 0 && comma >= 0) return dot > comma ? "dot" : "comma";
  const at = Math.max(dot, comma);
  if (at < 0) return null;
  const after = digits.length - at - 1;
  // three digits after a single mark reads as thousands in one locale and decimals in the other
  if (after === 3 && digits.indexOf(digits[at]!) === at) return null;
  // two marks of the same kind can only be thousands, so the other one is the decimal mark
  if (digits.indexOf(digits[at]!) !== at) return digits[at] === "," ? "dot" : "comma";
  return digits[at] === "." ? "dot" : "comma";
}

/** The amount as a plain decimal ("1250.5"), in the file's locale, or null when it doesn't read. */
function normaliseDigits(digits: string, locale: Locale): string | null {
  const dec = locale === "dot" ? "." : ",";
  const thou = locale === "dot" ? "," : ".";
  const [whole, frac, extra] = digits.split(dec);
  if (extra !== undefined) return null;
  if (frac !== undefined && !/^\d{1,6}$/.test(frac)) return null;
  if (whole.includes(thou)) {
    if (!new RegExp(`^\\d{1,3}(\\${thou}\\d{3})+$`).test(whole)) return null;
  } else if (!/^\d+$/.test(whole)) return null;
  const w = whole.split(thou).join("").replace(/^0+(?=\d)/, "");
  return frac !== undefined ? `${w}.${frac}` : w;
}

// ------------------------------------------------------------------ names and addresses

/** A name as compared: no accents, no punctuation, lowercase, single spaces. */
export function nameKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The keys a name is matched under: as written, and "Last, First" turned round. */
function nameKeys(name: string): string[] {
  const keys = [nameKey(name)];
  const comma = /^([^,]+),\s*([^,]+)$/.exec(name.trim());
  if (comma) keys.push(nameKey(`${comma[2]} ${comma[1]}`));
  return [...new Set(keys.filter(Boolean))];
}

export type AddressSource = "file" | "contacts" | "past run";

export type AddressCandidate = { address: string; from: Exclude<AddressSource, "file">; label: string };

/** Saved addresses by name: the browser's contacts and past runs on this network. */
export type AddressBook = Map<string, AddressCandidate[]>;

/** A Gloam address or @name a row can be paid at. */
export function isPayableAddress(s: string): boolean {
  const t = s.trim();
  return isValidReceiveTag(t) || nameFromPayInput(t) !== null;
}

/**
 * Build the address book. Contacts first; then past runs, newest first, each
 * name once (the newest run's address, so a moved address follows them). A
 * row paid to an @name keeps the name, so it pays whoever holds it now.
 */
export function addressBook(
  contacts: readonly { label: string; tag: string }[],
  runs: readonly Pick<PayrollBatch, "title" | "createdAt" | "rows">[]
): AddressBook {
  const book: AddressBook = new Map();
  const add = (name: string, c: AddressCandidate) => {
    for (const key of nameKeys(name)) {
      const list = book.get(key) ?? [];
      if (!list.some((x) => x.address.toLowerCase() === c.address.toLowerCase())) list.push(c);
      book.set(key, list);
    }
  };
  for (const c of contacts) {
    if (isValidReceiveTag(c.tag)) add(c.label, { address: c.tag.trim(), from: "contacts", label: c.label });
  }
  const seen = new Set<string>();
  for (const run of [...runs].sort((a, b) => b.createdAt - a.createdAt)) {
    for (const r of run.rows) {
      if (r.kind !== "gloam") continue;
      const address = r.payName ? `@${r.payName}` : r.recipient;
      if (!address || !isPayableAddress(address)) continue;
      const key = nameKey(r.name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      add(r.name, { address, from: "past run", label: run.title });
    }
  }
  return book;
}

function lookUp(book: AddressBook, name: string): AddressCandidate[] {
  const out: AddressCandidate[] = [];
  for (const key of nameKeys(name)) {
    for (const c of book.get(key) ?? []) {
      if (!out.some((x) => x.address.toLowerCase() === c.address.toLowerCase())) out.push(c);
    }
  }
  return out;
}

// ------------------------------------------------------------------ reading a pay run

export type ImportedRow = {
  /** The line the row starts on in the file. */
  line: number;
  name: string;
  /** Net pay as a plain decimal in `currency`, like "1250.00". */
  amount: string;
  currency: Fiat;
  payDate?: string;
  email?: string;
  /** A Gloam address or @name, or "" for a claim link. */
  address: string;
  addressFrom: AddressSource | null;
  /** Saved addresses that disagree, for the person to pick from. */
  candidates?: AddressCandidate[];
  /** The file's Gloam address column held something that isn't one. */
  addressError?: string;
  /** Worth a look, not a reason to leave the row out. */
  warning?: string;
};

export type SkippedRow = { line: number; name: string; reason: string };

export type ImportMapping = {
  /** Header names as the file writes them. */
  name: string;
  amount: string;
  currency: string | null;
  payDate: string | null;
  address: string | null;
  /** The gross column, named so it is clear it was not used. */
  notUsed: string | null;
};

export type PayRun = {
  provider: ImportProviderId;
  mapping: ImportMapping;
  /** Rows to pay, in file order. */
  rows: ImportedRow[];
  skipped: SkippedRow[];
  /** Readable rows per currency code (payable or not), so the dialog can offer the other run. */
  currencies: Record<string, number>;
  /** Where the currency came from when no column names it, for the mapping line. */
  currencySource: "column" | "symbol" | "header" | "provider" | "you" | null;
  /** The file names no currency and the person has not said one yet: nothing is mapped until they do. */
  needsCurrency: boolean;
  payDates: string[];
  /** Stablecoin denominations read as their currency (USDC as USD), to say so. */
  denominations: string[];
};

export type ReadOptions = {
  /** What this run pays: USD for a dollar stablecoin, EUR for EURC, null for anything else. */
  payIn: Fiat | null;
  /** The person's answer when the file names no currency. */
  currency?: Fiat | null;
  book?: AddressBook;
};

const TOTALS = /^(grand\s+)?(sub\s*)?totals?\b|^sum\b|^company\s+totals?\b|^all\s+(employees|people|workers)\b/i;

const MAX_HEADER_SEARCH = 25;

/** Read a provider's export into a pay run, or say why it can't be read. */
export function readPayRun(text: string, preset: ImportPreset, opts: ReadOptions): PayRun | { error: string } {
  const { records, delimiter, error } = readCsvRecords(text);
  if (error) return { error };
  if (!records.length) return { error: "This file is empty." };

  // The header is the first record with a name and a net pay column: reports often start with title lines.
  let at = -1;
  let cols: Columns | null = null;
  let grossOnly = false;
  for (let i = 0; i < Math.min(records.length, MAX_HEADER_SEARCH); i++) {
    const c = columnsOf(records[i]!.cells, preset);
    if (hasName(c) && c.net >= 0) {
      at = i;
      cols = c;
      break;
    }
    if (hasName(c) && c.gross >= 0) grossOnly = true;
  }
  if (!cols || at < 0) {
    return {
      error: grossOnly
        ? `This file has gross pay but no net pay. Gloam pays what people take home, so export it from ${preset.label} with a net pay column.`
        : `This doesn't read as a ${preset.label} export: no name and net pay columns. In ${preset.label}: ${preset.report.charAt(0).toLowerCase()}${preset.report.slice(1)}.`,
    };
  }
  const header = records[at]!.cells;
  const width = header.length;
  const body = records.slice(at + 1);
  const cell = (cells: string[], i: number) => (i >= 0 ? (cells[i] ?? "").trim() : "");

  // The decimal mark, from the amounts that show it; one that could be either follows the file.
  const marks = new Set<Locale>();
  for (const r of body) {
    const m = moneyParts(cell(r.cells, cols.net));
    if (m && !("error" in m)) {
      const mark = decimalMarkOf(m.digits);
      if (mark) marks.add(mark);
    }
  }
  if (marks.size > 1) return { error: "The amounts mix two number styles (1,250.00 and 1.250,00). Export the file again with one." };
  const locale: Locale = marks.size ? [...marks][0]! : delimiter === ";" ? "comma" : "dot";

  const headerCur = cols.currency < 0 ? headerCurrency(header[cols.net] ?? "") : null;
  const mapping: ImportMapping = {
    name: cols.name >= 0 ? header[cols.name]! : `${header[cols.first]} + ${header[cols.last]}`,
    amount: header[cols.net]!,
    currency: cols.currency >= 0 ? header[cols.currency]! : null,
    payDate: cols.payDate >= 0 ? header[cols.payDate]! : null,
    address: cols.gloam >= 0 ? header[cols.gloam]! : null,
    notUsed: cols.gross >= 0 ? header[cols.gross]! : null,
  };

  const rows: ImportedRow[] = [];
  const skipped: SkippedRow[] = [];
  const currencies: Record<string, number> = {};
  const denominations = new Set<string>();
  const payDates: string[] = [];
  let currencySource: PayRun["currencySource"] = null;
  let needsCurrency = false;
  /** Every named row's amount so far, signed, to spot a totals row with no label. */
  const above: string[] = [];

  for (const r of body) {
    const c = r.cells;
    const name = (
      cols.name >= 0 ? cell(c, cols.name) : [cell(c, cols.first), cell(c, cols.last)].filter(Boolean).join(" ")
    )
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
    const netRaw = cell(c, cols.net);
    const shown = name || `Line ${r.line}`;
    const skip = (reason: string) => skipped.push({ line: r.line, name: shown, reason });

    // a totals row: says so in its name or first cell, or has no name and adds up the rows above
    if (TOTALS.test(name) || (!name && c.some((x) => TOTALS.test(x.trim())))) {
      skip("Totals row.");
      continue;
    }
    if (lastFilled(c) >= width) {
      skip('This row has more cells than the header. An amount like 1,250.00 needs quotes around it in a comma file.');
      continue;
    }
    const m = moneyParts(netRaw);
    if (!m) {
      skip("No net pay on this row.");
      continue;
    }
    if ("error" in m) {
      skip(`Couldn't read the net pay "${m.error.slice(0, 24)}".`);
      continue;
    }
    const value = normaliseDigits(m.digits, locale);
    if (value === null) {
      skip(`Couldn't read the net pay "${netRaw.slice(0, 24)}".`);
      continue;
    }
    if (!name) {
      // the sum of the named rows above it: a totals row without a label
      const signed = m.negative ? `-${value}` : value;
      skip(above.length > 1 && sumDecimals(above) === sumDecimals([signed]) ? "Looks like a totals row: it adds up the rows above." : "No name on this row.");
      continue;
    }
    above.push(m.negative ? `-${value}` : value);
    if (m.negative) {
      skip("Net pay is below zero.");
      continue;
    }
    if (/^0+(\.0+)?$/.test(value)) {
      skip("Net pay is 0.");
      continue;
    }
    if (preset.skipStatus && cols.status >= 0) {
      const status = cell(c, cols.status);
      const hit = preset.skipStatus.find((s) => s.match.test(status));
      if (hit) {
        skip(hit.reason);
        continue;
      }
    }

    // the currency: the column, else the amount's own mark, else the header, else the provider's
    // one currency, else what the person said. "$" alone is any dollar, so it only has to agree.
    const colCode = cols.currency >= 0 ? currencyCode(cell(c, cols.currency)) : "";
    const symCode = m.symbol && m.symbol !== "$" ? currencyCode(m.symbol) : "";
    const code = colCode || symCode || headerCur || preset.defaultCurrency || opts.currency || "";
    const source: PayRun["currencySource"] = colCode
      ? "column"
      : symCode
        ? "symbol"
        : headerCur
          ? "header"
          : preset.defaultCurrency
            ? "provider"
            : opts.currency
              ? "you"
              : null;
    if (colCode && symCode && !sameMoney(colCode, symCode)) {
      skip(`The amount shows ${symCode} but the currency column says ${colCode}.`);
      continue;
    }
    if (code && m.symbol === "$" && !isDollar(code)) {
      skip(`The amount shows $ but ${source === "you" ? "you picked" : "the file says"} ${code}.`);
      continue;
    }
    if (!code) {
      // a currency column left blank on one row: that row only
      if (cols.currency >= 0) {
        skip("No currency on this row.");
        continue;
      }
      needsCurrency = true;
      currencies["?"] = (currencies["?"] ?? 0) + 1;
      continue;
    }
    currencySource = currencySource ?? source;
    currencies[code] = (currencies[code] ?? 0) + 1;
    const fiat = payableFiat(code);
    if (!fiat) {
      skip(`In ${code}. Gloam pays dollar stablecoins and EURC, so this row is left out. Nothing is converted.`);
      continue;
    }
    if (opts.payIn !== fiat) {
      skip(
        opts.payIn
          ? `In ${fiat}. This run pays in ${opts.payIn === "USD" ? "a dollar stablecoin" : "EURC"}, so it is left out. Nothing is converted.`
          : `In ${fiat}. Pick ${fiat === "USD" ? "a dollar stablecoin" : "EURC"} under Pay in to pay it.`
      );
      continue;
    }

    if (code !== fiat) denominations.add(code);
    const payDate = cell(c, cols.payDate);
    if (payDate && !payDates.includes(payDate)) payDates.push(payDate);
    const email = cell(c, cols.email);

    // where to pay: the file's own Gloam address, else a saved one, else a claim link
    let address = "";
    let addressFrom: AddressSource | null = null;
    let candidates: AddressCandidate[] | undefined;
    let addressError: string | undefined;
    let warning: string | undefined;
    const inFile = cell(c, cols.gloam);
    if (inFile) {
      if (isPayableAddress(inFile)) {
        address = inFile;
        addressFrom = "file";
      } else {
        address = inFile;
        addressError = /^0x[0-9a-fA-F]{40}$/.test(inFile)
          ? "That is a public wallet: paying it would show the amount. Use their Gloam address, or clear it for a claim link."
          : "Not a Gloam address or @name. Fix it, or clear it for a claim link.";
      }
    } else if (opts.book) {
      const found = lookUp(opts.book, name);
      if (found.length === 1) {
        address = found[0]!.address;
        addressFrom = found[0]!.from;
      } else if (found.length > 1) {
        candidates = found;
        warning = "Saved under two addresses. Pick one, or leave it for a claim link.";
      }
    }
    rows.push({
      line: r.line,
      name,
      amount: value,
      currency: fiat,
      ...(payDate ? { payDate } : {}),
      ...(email ? { email } : {}),
      address,
      addressFrom,
      ...(candidates ? { candidates } : {}),
      ...(addressError ? { addressError } : {}),
      ...(warning ? { warning } : {}),
    });
  }

  // the same name twice is shown, never merged: two lines may be two contracts
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(nameKey(r.name), (counts.get(nameKey(r.name)) ?? 0) + 1);
  for (const r of rows) {
    if ((counts.get(nameKey(r.name)) ?? 0) > 1 && !r.warning) r.warning = "In this file more than once. Check it isn't paid twice.";
  }

  // a file with no currency anywhere maps nothing until the person says which it is
  if (needsCurrency && !opts.currency) {
    return { provider: preset.id, mapping, rows: [], skipped, currencies, currencySource: null, needsCurrency: true, payDates, denominations: [] };
  }
  return { provider: preset.id, mapping, rows, skipped, currencies, currencySource, needsCurrency: false, payDates, denominations: [...denominations] };
}

/** Two codes for the same money (USDC and USD). */
function sameMoney(a: string, b: string): boolean {
  return (payableFiat(a) ?? a) === (payableFiat(b) ?? b);
}

/** A code "$" can stand for: US dollars (or a dollar stablecoin) and the other dollars (CAD, AUD, SGD). */
function isDollar(code: string): boolean {
  return payableFiat(code) === "USD" || /^[A-Z]{2}D$/.test(code);
}

function stripZeros(v: string): string {
  return v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v;
}

/** Exact decimal sum, no floats: amounts are money. A value may start with "-". */
export function sumDecimals(values: string[]): string {
  let scale = 0;
  for (const v of values) scale = Math.max(scale, (v.split(".")[1] ?? "").length);
  let total = 0n;
  for (const v of values) {
    const neg = v.startsWith("-");
    const [w, f = ""] = (neg ? v.slice(1) : v).split(".");
    const units = BigInt(w + f.padEnd(scale, "0"));
    total += neg ? -units : units;
  }
  const sign = total < 0n ? "-" : "";
  const abs = total < 0n ? -total : total;
  if (!scale) return sign + abs.toString();
  const s = abs.toString().padStart(scale + 1, "0");
  return sign + stripZeros(`${s.slice(0, -scale)}.${s.slice(-scale)}`);
}

// ------------------------------------------------------------------ into the payroll list

/** One cell of the payroll list: quoted when it holds a comma, quote or line break. */
function listCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** The private note each person's payment carries: the pay date, when the file has one. */
export function importNote(row: Pick<ImportedRow, "payDate">): string {
  return row.payDate ? `Net pay, ${row.payDate}` : "";
}

/**
 * The rows as the payroll list lib/payroll reads (name, gloam_address, amount,
 * note), so an imported run goes through the same checks, name lookups and
 * pay list as a typed one.
 */
export function payrollListFromImport(rows: readonly Pick<ImportedRow, "name" | "address" | "amount" | "payDate">[]): string {
  const withNotes = rows.some((r) => importNote(r));
  return [
    withNotes ? "name,gloam_address,amount,note" : "name,gloam_address,amount",
    ...rows.map((r) => [r.name, r.address.trim(), r.amount, ...(withNotes ? [importNote(r)] : [])].map(listCell).join(",")),
  ].join("\n");
}

/** The run's title: "Gusto pay run 11/30/2026", or just the provider's when the dates differ. */
export function importTitle(preset: Pick<ImportPreset, "label">, payDates: string[]): string {
  return payDates.length === 1 ? `${preset.label} pay run ${payDates[0]}`.slice(0, 60) : `${preset.label} pay run`;
}

/** What money a token is: USD for a dollar stablecoin, EUR for EURC, null for anything else. */
export function fiatOfToken(t: { kind: string; peg?: string } | null | undefined): Fiat | null {
  if (!t || t.kind !== "stablecoin") return null;
  if (!t.peg) return "USD";
  return t.peg === "EUR" ? "EUR" : null;
}

/**
 * Why an imported list can't be paid in the currency picked now: it was read
 * in one currency, and paying it in another would convert it without a word.
 */
export function importBlocker(imported: { label: string; currency: Fiat } | null, payIn: Fiat | null): string | null {
  if (!imported || imported.currency === payIn) return null;
  return imported.currency === "USD"
    ? `This list from ${imported.label} is in USD. Pay it in a dollar stablecoin.`
    : `This list from ${imported.label} is in EUR. Pay it in EURC.`;
}
