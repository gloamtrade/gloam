/**
 * Self-test: pay-run import (lib/payrollImport). A payroll provider's export
 * (Deel, Gusto, Rippling, Remote, Request Finance) is read in the browser into
 * the payroll list, with net pay as the amount and the name as the name.
 *
 * Sample files (scripts/fixtures/payroll-import/*.csv) are made up, fake names
 * only, and shaped like each provider's export as far as its public help pages
 * say (the rest is marked "guess" in the presets). Covered:
 *   - net pay is the amount, never gross; the name from a name column or first + last
 *   - title lines before the header, a byte order mark, UTF-16, a spreadsheet file refused
 *   - commas inside quoted names ("Okafor, Chidi", "Reyes, Jr."), a line break inside a cell
 *   - totals rows (labelled, and one with no label that adds up the rows above)
 *   - currency: dollars and euros paid in their own stablecoin only, every other currency
 *     left out with a line that says nothing is converted, mixed files split by currency,
 *     a file that names no currency asks, "$" against a column that says otherwise
 *   - 1.234,56 amounts in a semicolon file, and a file mixing two number styles refused
 *   - Request Finance rows already paid or rejected left out, its wallet column ignored
 *   - addresses from contacts and past runs (exact names only, "Last, First" too), two saved
 *     addresses for one name never picked between, a public wallet in the file flagged
 *   - the list it makes reads back through lib/payroll exactly, amounts to the unit
 *   - nothing in the import reaches the network
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-payroll-import.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import "./browser-shim.mjs";
import { parseUnits, type Address } from "viem";

// Nothing in an import may reach the network: any fetch fails the test.
const realFetch = globalThis.fetch;
let fetched = 0;
globalThis.fetch = (async () => {
  fetched++;
  throw new Error("the import must not use the network");
}) as typeof fetch;

const {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  IMPORT_PRESETS,
  addressBook,
  decodeExportFile,
  fiatOfToken,
  importBlocker,
  importTitle,
  payrollListFromImport,
  presetFor,
  readCsvRecords,
  readPayRun,
  sumDecimals,
} = await import("../src/lib/payrollImport");
type PayRun = import("../src/lib/payrollImport").PayRun;
type ReadOptions = import("../src/lib/payrollImport").ReadOptions;
const { parsePayrollCsv } = await import("../src/lib/payroll");
const { assetDecimals } = await import("../src/lib/shield");

let passed = 0;
function test(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve(fn()).then(() => {
    passed++;
    console.log(`ok  ${name}`);
  });
}

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/payroll-import/${name}`, import.meta.url)));
const text = (name: string) => {
  const d = decodeExportFile(new Uint8Array(fixture(name)));
  assert.ok("text" in d, name);
  return d.text;
};

function read(name: string, id: Parameters<typeof presetFor>[0], opts: ReadOptions): PayRun {
  const r = readPayRun(text(name), presetFor(id), opts);
  if ("error" in r) assert.fail(`${name}: ${r.error}`);
  return r;
}

const names = (r: PayRun) => r.rows.map((x) => x.name);
const reasonFor = (r: PayRun, who: string) => r.skipped.find((s) => s.name === who)?.reason ?? "";

// Real Gloam addresses (P-256 public keys), as a contact or a past run holds them.
async function tag(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return `gloamr1.${Buffer.from(spki).toString("base64url")}`;
}
const [TAG_MAYA, TAG_CHIDI, TAG_WEI_CONTACT, TAG_WEI_RUN] = [await tag(), await tag(), await tag(), await tag()];
const IN_FILE =
  "gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEorFtWjubHEm4p-thBynlojBG3GqPB7idevKedF0-YMWUspPTijG5xZHuCenu9mFWlhz_BTpwxauH3QII9-qNFw";

const run = (title: string, createdAt: number, rows: { name: string; recipient: string; payName?: string }[]) => ({
  title,
  createdAt,
  rows: rows.map((r, i) => ({
    id: `${createdAt}-${i}`,
    name: r.name,
    recipient: r.recipient,
    kind: "gloam" as const,
    ...(r.payName ? { payName: r.payName } : {}),
    amount: "1",
    status: "paid" as const,
  })),
});

const BOOK = addressBook(
  [
    { label: "Maya Lindqvist", tag: TAG_MAYA },
    { label: "Wei Chen", tag: TAG_WEI_CONTACT },
  ],
  [
    run("Payroll Oct 31", 2_000, [
      { name: "Chidi Okafor", recipient: TAG_CHIDI },
      { name: "Wei Chen", recipient: TAG_WEI_RUN },
      { name: "Sofia Alvarez", recipient: TAG_MAYA, payName: "sofia" },
    ]),
    // an older run's address for the same person loses to the newer one
    run("Payroll Sep 30", 1_000, [{ name: "Chidi Okafor", recipient: TAG_MAYA }]),
  ]
);

// ------------------------------------------------------------------ Deel

await test("Deel: net pay and the name, never gross; mixed currency split, GBP refused", () => {
  const r = read("deel.csv", "deel", { payIn: "USD", book: BOOK });
  assert.equal(r.mapping.amount, "net_pay");
  assert.equal(r.mapping.notUsed, "gross_pay");
  assert.equal(r.mapping.name, "employee_name");
  assert.equal(r.mapping.currency, "currency");
  assert.deepEqual(names(r), ["Maya Lindqvist", "Okafor, Chidi", "Wei Chen"]);
  assert.deepEqual(
    r.rows.map((x) => x.amount),
    ["5612.40", "4790.15", "2410.00"]
  );
  assert.ok(r.rows.every((x) => x.currency === "USD" && x.payDate === "2026-11-28"));
  // EUR rows wait for an EURC run, GBP is refused, nothing converted
  assert.match(reasonFor(r, "Lucía Fernández"), /^In EUR\. This run pays in a dollar stablecoin.*Nothing is converted/);
  assert.match(reasonFor(r, "Priya Raman"), /^In GBP\. Gloam pays dollar stablecoins and EURC.*Nothing is converted/);
  assert.match(reasonFor(r, "Jonah Pierce"), /Net pay is 0/);
  assert.deepEqual(r.currencies, { USD: 3, EUR: 2, GBP: 1 });
});

await test("Deel: the same file paid in EURC takes only the euro rows", () => {
  const r = read("deel.csv", "deel", { payIn: "EUR" });
  assert.deepEqual(names(r), ["Lucía Fernández", "Tomás Novak"]);
  assert.deepEqual(r.rows.map((x) => x.amount), ["3866.72", "3511.09"]);
  assert.match(reasonFor(r, "Maya Lindqvist"), /^In USD\. This run pays in EURC/);
});

await test("Deel: paying in a token that isn't a dollar or euro stablecoin maps nobody", () => {
  const r = read("deel.csv", "deel", { payIn: null });
  assert.equal(r.rows.length, 0);
  assert.match(reasonFor(r, "Maya Lindqvist"), /Pick a dollar stablecoin under Pay in/);
  assert.match(reasonFor(r, "Lucía Fernández"), /Pick EURC under Pay in/);
});

await test("Deel: addresses from contacts and past runs, exact names, Last, First turned round", () => {
  const r = read("deel.csv", "deel", { payIn: "USD", book: BOOK });
  const maya = r.rows.find((x) => x.name === "Maya Lindqvist")!;
  assert.equal(maya.address, TAG_MAYA);
  assert.equal(maya.addressFrom, "contacts");
  // "Okafor, Chidi" in the file is "Chidi Okafor" in the run, and the newest run wins
  const chidi = r.rows.find((x) => x.name === "Okafor, Chidi")!;
  assert.equal(chidi.address, TAG_CHIDI);
  assert.equal(chidi.addressFrom, "past run");
  // two different saved addresses: none picked, both offered
  const wei = r.rows.find((x) => x.name === "Wei Chen")!;
  assert.equal(wei.address, "");
  assert.deepEqual(new Set(wei.candidates!.map((c) => c.address)), new Set([TAG_WEI_CONTACT, TAG_WEI_RUN]));
  assert.match(wei.warning ?? "", /two addresses/);
});

await test("Deel: no address anywhere means a claim link, as a typed list", () => {
  const r = read("deel.csv", "deel", { payIn: "USD" });
  assert.ok(r.rows.every((x) => x.address === "" && x.addressFrom === null));
});

// ------------------------------------------------------------------ Gusto

await test("Gusto: byte order mark and title lines before the header, first + last name", () => {
  assert.equal(fixture("gusto.csv")[0], 0xef);
  const r = read("gusto.csv", "gusto", { payIn: "USD", book: BOOK });
  assert.equal(r.mapping.name, "First name + Last name");
  assert.equal(r.mapping.amount, "Net pay");
  assert.equal(r.mapping.notUsed, "Gross earnings");
  assert.equal(r.mapping.payDate, "Check date");
  assert.equal(r.currencySource, "provider");
  assert.deepEqual(names(r), ["Sofia Alvarez", "Marco Reyes, Jr.", "Wei Chen", "Danielle Brooks"]);
  assert.deepEqual(r.rows.map((x) => x.amount), ["3204.34", "2901.88", "3749.75", "1723.93"]);
  assert.deepEqual(r.skipped.map((s) => s.reason), ["Totals row."]);
  assert.deepEqual(r.payDates, ["11/30/2026"]);
  // a past run paid Sofia at @sofia: the name is kept, so it pays whoever holds it now
  assert.equal(r.rows[0]!.address, "@sofia");
});

await test("Gusto: a EURC run takes nobody from a dollar payroll", () => {
  const r = read("gusto.csv", "gusto", { payIn: "EUR" });
  assert.equal(r.rows.length, 0);
  assert.equal(r.skipped.filter((s) => /^In USD/.test(s.reason)).length, 4);
});

// ------------------------------------------------------------------ Rippling

await test("Rippling: a line break inside a cell, a negative net, CAD refused, the unlabelled total", () => {
  const r = read("rippling.csv", "rippling", { payIn: "USD" });
  assert.deepEqual(names(r), ["Hana Sato", "Leo Okonkwo", "Amara Diallo"]);
  assert.deepEqual(r.rows.map((x) => x.amount), ["4512.18", "3987.40", "3401.66"]);
  assert.match(reasonFor(r, "Ruth Kowalski"), /below zero/);
  assert.match(reasonFor(r, "Ben Harlow"), /^In CAD\./);
  const total = r.skipped.find((s) => s.name.startsWith("Line "))!;
  assert.match(total.reason, /totals row: it adds up the rows above/);
  // Amara's memo runs over two lines, so Ruth's row starts on line 9
  assert.equal(r.skipped.find((s) => s.name === "Ruth Kowalski")!.line, 9);
});

await test("Rippling: a Gloam address in the file is used, a public wallet there is flagged", () => {
  const r = read("rippling.csv", "rippling", { payIn: "USD", book: BOOK });
  assert.equal(r.mapping.address, "Gloam address");
  const hana = r.rows.find((x) => x.name === "Hana Sato")!;
  assert.equal(hana.address, IN_FILE);
  assert.equal(hana.addressFrom, "file");
  const leo = r.rows.find((x) => x.name === "Leo Okonkwo")!;
  assert.match(leo.addressError ?? "", /public wallet/);
});

await test("Rippling without a currency column asks, and maps nothing until answered", () => {
  const noCurrency = text("rippling.csv")
    .split("\n")
    .map((l) => l.replace(/,(USD|CAD),/, ",,"))
    .join("\n")
    .replace("Net pay,Currency,", "Net pay,Pay group,");
  const asked = readPayRun(noCurrency, presetFor("rippling"), { payIn: "USD" });
  assert.ok(!("error" in asked));
  assert.equal(asked.needsCurrency, true);
  assert.equal(asked.rows.length, 0);
  const answered = readPayRun(noCurrency, presetFor("rippling"), { payIn: "USD", currency: "USD" });
  assert.ok(!("error" in answered));
  assert.equal(answered.currencySource, "you");
  assert.deepEqual(names(answered), ["Hana Sato", "Leo Okonkwo", "Amara Diallo", "Ben Harlow"]);
  // told EUR, the dollar run takes none of them
  const euro = readPayRun(noCurrency, presetFor("rippling"), { payIn: "USD", currency: "EUR" });
  assert.ok(!("error" in euro));
  assert.equal(euro.rows.length, 0);
});

// ------------------------------------------------------------------ Remote

await test("Remote: semicolons, 3.912,47 amounts, Grand total skipped, billing currency", () => {
  const r = read("remote.csv", "remote", { payIn: "EUR" });
  assert.equal(r.mapping.currency, "Billing Currency");
  assert.equal(r.mapping.amount, "Net Pay");
  assert.equal(r.mapping.notUsed, "Base Salary");
  assert.deepEqual(names(r), ["Zoë Müller", "João Silva", "Inès Laurent"]);
  assert.deepEqual(r.rows.map((x) => x.amount), ["3912.47", "2288.35", "3548.90"]);
  assert.deepEqual(r.skipped.map((s) => s.reason), ["Totals row."]);
  assert.ok(presetFor("remote").remark?.includes("billing currency"));
});

await test("Remote: the same report saved as UTF-16 by Excel reads the same", () => {
  const utf8 = text("remote.csv");
  const body = Buffer.from(utf8, "utf16le");
  const bytes = new Uint8Array([0xff, 0xfe, ...body]);
  const d = decodeExportFile(bytes);
  assert.ok("text" in d);
  assert.equal(d.text, utf8);
});

// ------------------------------------------------------------------ Request Finance

await test("Request Finance: paid and rejected left out, USDC read as USD, INR refused, wallets ignored", () => {
  const r = read("request-finance.csv", "request", { payIn: "USD" });
  assert.deepEqual(names(r), ["Nia Mensah", "Elias Varga"]);
  assert.deepEqual(r.rows.map((x) => x.amount), ["3200.00", "2750.50"]);
  assert.deepEqual(r.denominations, ["USDC"]);
  assert.match(reasonFor(r, "Kemi Adeyemi"), /Already paid in Request Finance/);
  assert.match(reasonFor(r, "Oskar Lind"), /Cancelled or rejected/);
  assert.match(reasonFor(r, "Arjun Mehta"), /^In INR\..*Nothing is converted/);
  assert.match(reasonFor(r, "Clara Rossi"), /^In EUR\./);
  // the public wallet column is never an address to pay
  assert.ok(r.rows.every((x) => x.address === "" && !x.addressError));
  assert.equal(r.mapping.address, null);
  assert.equal(r.mapping.currency, "Invoice Currency");
});

await test("Request Finance: the EURC invoice goes to an EURC run", () => {
  const r = read("request-finance.csv", "request", { payIn: "EUR" });
  assert.deepEqual(names(r), ["Clara Rossi"]);
  assert.deepEqual(r.denominations, ["EURC"]);
});

// ------------------------------------------------------------------ edge cases

await test("a spreadsheet file is refused with what to do", () => {
  const zip = decodeExportFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]));
  assert.ok("error" in zip && /Export the report as CSV/.test(zip.error));
  const xls = decodeExportFile(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1]));
  assert.ok("error" in xls && /Excel file/.test(xls.error));
});

await test("a file without net pay says so, and never pays gross", () => {
  const r = readPayRun("Employee name,Gross pay,Currency\nAda Obi,5000,USD", presetFor("rippling"), { payIn: "USD" });
  assert.ok("error" in r);
  assert.match(r.error, /gross pay but no net pay/);
  const other = readPayRun("foo,bar\n1,2", presetFor("gusto"), { payIn: "USD" });
  assert.ok("error" in other && /doesn't read as a Gusto export/.test(other.error));
});

await test("a currency in the header: Net pay (EUR)", () => {
  const r = readPayRun("Employee Name;Net Pay (EUR)\nZoë Müller;1.250,00", presetFor("remote"), { payIn: "EUR" });
  assert.ok(!("error" in r));
  assert.equal(r.currencySource, "header");
  assert.deepEqual(r.rows.map((x) => [x.name, x.amount]), [["Zoë Müller", "1250.00"]]);
  // "NET PAY" is not a currency
  const caps = readPayRun("EMPLOYEE NAME,NET PAY\nAda Obi,10", presetFor("rippling"), { payIn: "USD" });
  assert.ok(!("error" in caps) && caps.needsCurrency);
});

await test("an amount's own symbol names its currency, and must agree with the column", () => {
  const r = readPayRun(
    'Employee name,Net pay,Currency\nAda Obi,"€1.250,00",EUR\nBo Lee,"€900,00",USD\nCy Dee,$500,EUR\nDi Fox,$500,USD\nEd Gu,"USD 75,50",',
    presetFor("rippling"),
    { payIn: "EUR" }
  );
  assert.ok(!("error" in r));
  assert.deepEqual(names(r), ["Ada Obi"]);
  assert.match(reasonFor(r, "Bo Lee"), /shows EUR but the currency column says USD/);
  assert.match(reasonFor(r, "Cy Dee"), /shows \$ but the file says EUR/);
  assert.match(reasonFor(r, "Di Fox"), /^In USD\./);
  // a blank currency cell in a file that has the column: that row only
  assert.match(reasonFor(r, "Ed Gu"), /^In USD\.|No currency/);
});

await test("a file mixing 1,250.00 and 1.250,00 is refused, not guessed", () => {
  const r = readPayRun('Employee name;Net pay;Currency\nAda;1.250,00;EUR\nBo;1,250.00;EUR', presetFor("rippling"), { payIn: "EUR" });
  assert.ok("error" in r && /two number styles/.test(r.error));
});

await test("an unquoted 1,250.00 in a comma file shifts the row, so it is left out", () => {
  const r = readPayRun("Employee name,Net pay,Currency\nAda Obi,1,250.00,USD\nBo Lee,900.00,USD", presetFor("rippling"), { payIn: "USD" });
  assert.ok(!("error" in r));
  assert.deepEqual(names(r), ["Bo Lee"]);
  assert.match(reasonFor(r, "Ada Obi"), /more cells than the header/);
});

await test("a trailing comma is not an extra cell; an empty line is nothing", () => {
  const r = readPayRun("Employee name,Net pay,Currency,\nAda Obi,10.00,USD,\n,,,\n\nBo Lee,5,USD,", presetFor("rippling"), { payIn: "USD" });
  assert.ok(!("error" in r));
  assert.deepEqual(names(r), ["Ada Obi", "Bo Lee"]);
  assert.equal(r.skipped.length, 0);
});

await test("a quote that never closes is refused", () => {
  const r = readPayRun('Employee name,Net pay,Currency\n"Ada Obi,10,USD', presetFor("rippling"), { payIn: "USD" });
  assert.ok("error" in r && /never closes/.test(r.error));
});

await test("the same name twice is kept twice, with a warning", () => {
  const r = readPayRun("Employee name,Net pay,Currency\nAda Obi,10,USD\nada  obi,20,USD", presetFor("rippling"), { payIn: "USD" });
  assert.ok(!("error" in r));
  assert.equal(r.rows.length, 2);
  assert.ok(r.rows.every((x) => /more than once/.test(x.warning ?? "")));
});

await test("names match exactly: accents and case aside, never a near miss", () => {
  const book = addressBook([{ label: "Lucia Fernandez", tag: TAG_MAYA }], []);
  const r = readPayRun("Employee name,Net pay,Currency\nLUCÍA FERNÁNDEZ,10,USD\nLucia Fernandes,10,USD", presetFor("rippling"), {
    payIn: "USD",
    book,
  });
  assert.ok(!("error" in r));
  assert.equal(r.rows[0]!.address, TAG_MAYA);
  assert.equal(r.rows[1]!.address, "");
});

await test("the list it makes reads back through payroll exactly", () => {
  const asset = "0x00000000000000000000000000000000000000ee" as Address;
  const r = read("deel.csv", "deel", { payIn: "USD", book: BOOK });
  const rows = r.rows.map((x) => (x.name === "Wei Chen" ? { ...x, address: x.candidates![1]!.address } : x));
  const list = payrollListFromImport(rows);
  assert.ok(list.startsWith("name,gloam_address,amount,note\n"));
  const parsed = parsePayrollCsv(list, asset);
  assert.equal(parsed.error, null);
  assert.deepEqual(
    parsed.rows.map((x) => [x.name, x.kind, x.amount, x.note, x.error]),
    [
      ["Maya Lindqvist", "gloam", parseUnits("5612.40", assetDecimals(asset)), "Net pay, 2026-11-28", null],
      ["Okafor, Chidi", "gloam", parseUnits("4790.15", assetDecimals(asset)), "Net pay, 2026-11-28", null],
      ["Wei Chen", "gloam", parseUnits("2410.00", assetDecimals(asset)), "Net pay, 2026-11-28", null],
    ]
  );
  // a claim link row, a quote in a name, and no pay date: no note column
  const plain = payrollListFromImport([{ name: 'Ada "AJ" Obi', address: "", amount: "12.5" }]);
  assert.equal(plain, 'name,gloam_address,amount\n"Ada ""AJ"" Obi",,12.5');
  const back = parsePayrollCsv(plain, asset).rows[0]!;
  assert.equal(back.name, 'Ada "AJ" Obi');
  assert.equal(back.kind, "link");
});

await test("an @name from a past run reads back as a name to look up", () => {
  const asset = "0x00000000000000000000000000000000000000ee" as Address;
  const r = read("gusto.csv", "gusto", { payIn: "USD", book: BOOK });
  const parsed = parsePayrollCsv(payrollListFromImport(r.rows), asset);
  assert.equal(parsed.rows[0]!.payName, "sofia");
});

await test("titles, currency of a token, and the blocker when Pay in changes after an import", () => {
  assert.equal(importTitle(presetFor("gusto"), ["11/30/2026"]), "Gusto pay run 11/30/2026");
  assert.equal(importTitle(presetFor("deel"), ["2026-11-14", "2026-11-28"]), "Deel pay run");
  assert.equal(fiatOfToken({ kind: "stablecoin" }), "USD");
  assert.equal(fiatOfToken({ kind: "stablecoin", peg: "EUR" }), "EUR");
  assert.equal(fiatOfToken({ kind: "token" }), null);
  assert.equal(fiatOfToken(null), null);
  assert.equal(importBlocker(null, "EUR"), null);
  assert.equal(importBlocker({ label: "Gusto", currency: "USD" }, "USD"), null);
  assert.match(importBlocker({ label: "Gusto", currency: "USD" }, "EUR")!, /in USD\. Pay it in a dollar stablecoin/);
  assert.match(importBlocker({ label: "Remote", currency: "EUR" }, null)!, /in EUR\. Pay it in EURC/);
});

await test("more than 200 people: all read, none dropped, and the pay list refuses the run", () => {
  const asset = "0x00000000000000000000000000000000000000ee" as Address;
  const lines = ["Employee name,Net pay,Currency"];
  for (let i = 1; i <= IMPORT_MAX_ROWS + 1; i++) lines.push(`Person ${i},${i}.00,USD`);
  const r = readPayRun(lines.join("\n"), presetFor("rippling"), { payIn: "USD" });
  assert.ok(!("error" in r));
  assert.equal(r.rows.length, IMPORT_MAX_ROWS + 1);
  assert.match(parsePayrollCsv(payrollListFromImport(r.rows), asset).error ?? "", /200/);
});

await test("a file over the size cap is refused before it is read", () => {
  const big = decodeExportFile(new Uint8Array(IMPORT_MAX_BYTES + 1));
  assert.ok("error" in big);
});

await test("exact sums, no floats", () => {
  assert.equal(sumDecimals(["0.1", "0.2"]), "0.3");
  assert.equal(sumDecimals(["4512.18", "-125.00", "3010.92"]), "7398.1");
  assert.equal(sumDecimals(["-5", "2"]), "-3");
});

await test("RFC 4180 records: doubled quotes, line breaks, CRLF", () => {
  const { records, delimiter } = readCsvRecords('a,b\r\n"x ""y""","line one\r\nline two"\r\n');
  assert.equal(delimiter, ",");
  assert.deepEqual(records.map((r) => r.cells), [["a", "b"], ['x "y"', "line one\nline two"]]);
});

await test("every preset is one of the five, each with net pay columns and a report to export", () => {
  assert.deepEqual(IMPORT_PRESETS.map((p) => p.id), ["deel", "gusto", "rippling", "remote", "request"]);
  for (const p of IMPORT_PRESETS) {
    assert.ok(p.columns.net.length > 0 && p.report.length > 0, p.id);
    // gross is never one of the net names
    assert.ok(!p.columns.net.some((n) => /gross/i.test(n)), p.id);
  }
});

await test("nothing reached the network, and the import code has no way to", () => {
  assert.equal(fetched, 0);
  for (const f of ["../src/lib/payrollImport.ts", "../src/components/app/payroll/PayrollImport.tsx"]) {
    const src = readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
    assert.ok(!/\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|\btrack\(/.test(src), `${f} must stay in the browser`);
  }
});

globalThis.fetch = realFetch;
console.log(`\n${passed} pay-run import checks passed`);
