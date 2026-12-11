/**
 * Self-test: payroll runs for the books (lib/accountingExport) and the direct
 * connection to QuickBooks Online and Xero (lib/accounting, app/api/accounting).
 *
 * The files:
 *   - QuickBooks' journal entry import and Xero's manual journal import, to the
 *     byte, for one total and for one line per person
 *   - only paid rows; no address, claim link, code or transaction in the file;
 *     amounts in cents with no float, rounding that still balances; formula guard
 *   - a run in a token that is neither a dollar stablecoin nor EURC is refused
 * The connection (QuickBooks sandbox and Xero answered by a mock, no network):
 *   - with NEXT_PUBLIC_ACCOUNTING_CONNECT off, every route is a 404 and nothing
 *     is written
 *   - sign-in state: a callback without this browser's cookie, with another
 *     state's, with another provider's, or a second time, does nothing
 *   - tokens at rest: the store holds no token, opens with neither another
 *     browser's key nor another server secret, and can't be moved to another id
 *   - refresh before expiry and on a 401, the rotated refresh token kept; a
 *     refused refresh drops the connection
 *   - posting: the books' own currency checked first, accounts found by name,
 *     the lines passed through and never stored
 *   - disconnect revokes at the provider and deletes the tokens, even when the
 *     revoke fails
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-accounting.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { fileURLToPath } from "node:url";

process.env.GLOAM_PARTNERS_STORE = "memory";
process.env.GLOAM_RATE_LIMIT_KEY ??= Buffer.alloc(32, 1).toString("hex");
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.NEXT_PUBLIC_ACCOUNTING_CONNECT;
const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};

const X = await import("../src/lib/accountingExport");
const { accountingConnectOn, accountingConnectFrom } = await import("../src/lib/accounting/flag");
const { setBooksClock, setBooksFetch, QBO_SANDBOX_API } = await import("../src/lib/accounting/providers");
const V = await import("../src/lib/accounting/vault");
const { readJournal } = await import("../src/lib/accounting/post");
const { resetMemoryKv } = await import("../src/lib/partnersKv");
const connectRoute = await import("../src/app/api/accounting/connect/route");
const callbackRoute = await import("../src/app/api/accounting/callback/[provider]/route");
const statusRoute = await import("../src/app/api/accounting/status/route");
const postRoute = await import("../src/app/api/accounting/post/route");
const disconnectRoute = await import("../src/app/api/accounting/disconnect/route");

type PayrollBatch = import("../src/lib/payroll").PayrollBatch;
type Journal = import("../src/lib/accountingExport").Journal;

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  resetMemoryKv();
  (globalThis as { __gloamMcpRate?: Map<string, unknown> }).__gloamMcpRate?.clear();
  setBooksClock(null);
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const memValues = () =>
  [...((globalThis as { __gloamPartnersMem?: Map<string, { v: unknown }> }).__gloamPartnersMem ?? new Map()).entries()].map(
    ([k, e]) => [k, typeof e.v === "string" ? e.v : JSON.stringify([...(e.v as Iterable<unknown>)])] as const
  );
const booksKeys = () => memValues().filter(([k]) => k.startsWith(V.BOOKS_PREFIX));

// ------------------------------------------------------------------ a paid run

const ADDRESS = "gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEorFtWjubHEm4p";
const TICKET = "claim-code-that-is-a-bearer-secret";
const TX = "0x8f2a000000000000000000000000000000000000000000000000000000000a11";
const SENT = new Date(2026, 10, 30, 17, 5).getTime(); // 30 Nov 2026, local time

const batch: PayrollBatch = {
  id: "pr-1796000000000",
  title: "November payroll",
  createdAt: new Date(2026, 10, 29, 9).getTime(),
  chainId: 8453,
  pool: "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  employer: "0x0000000000000000000000000000000000000001",
  relay: true,
  status: "done",
  rows: [
    { id: "1", name: "Ada Obi", recipient: ADDRESS, kind: "gloam", amount: "1250000000", status: "paid", txHash: TX, sentAt: SENT - 60_000, note: "November salary" },
    { id: "2", name: "=HYPERLINK(\"x\")", recipient: "", kind: "link", amount: "99995000", status: "paid", ticket: TICKET, sentAt: SENT },
    { id: "3", name: "Bo Lee", recipient: ADDRESS, kind: "gloam", amount: "700000000", status: "failed" },
    { id: "4", name: "Cy, Dee", recipient: ADDRESS, kind: "gloam", amount: "300500000", status: "paid", sentAt: SENT - 120_000 },
  ],
};
const USDC = { symbol: "USDC", decimals: 6, fiat: "USD" as const };

function journal(detail: "total" | "person", over: Partial<Parameters<typeof X.journalForRun>[1]> = {}): Journal {
  const j = X.journalForRun(batch, { ...USDC, detail, expense: "Payroll Expenses", asset: "USDC (Gloam)", ...over });
  if ("error" in j) assert.fail(j.error);
  return j;
}

await test("one total: debit payroll, credit the stablecoin, paid rows only, rounded to the cent", () => {
  const j = journal("total");
  assert.equal(j.ref, "GLOAM-1796000000000");
  assert.ok(j.ref.length <= 21);
  assert.equal(j.date, "2026-11-30");
  assert.equal(j.people, 3);
  assert.equal(j.rounded, true);
  // 1250 + 99.995 + 300.50 = 1650.495, half up
  assert.deepEqual(
    j.lines.map((l) => [l.account, l.side, l.amount]),
    [
      ["Payroll Expenses", "debit", "1650.50"],
      ["USDC (Gloam)", "credit", "1650.50"],
    ]
  );
  assert.equal(j.narration, "November payroll: net pay, 3 people, paid in USDC with Gloam");
});

await test("QuickBooks file, to the byte", () => {
  assert.equal(
    X.quickBooksCsv(journal("total"), "mdy"),
    [
      "Journal No.,Journal Date,Account Name,Debits,Credits,Description,Name",
      "GLOAM-1796000000000,11/30/2026,Payroll Expenses,1650.50,,\"November payroll: net pay, 3 people, paid in USDC with Gloam\",",
      "GLOAM-1796000000000,11/30/2026,USDC (Gloam),,1650.50,\"November payroll: net pay, 3 people, paid in USDC with Gloam\",",
      "",
    ].join("\r\n")
  );
});

await test("one line per person: each name and net pay, the credit is their sum, a formula reads as text", () => {
  const j = journal("person");
  assert.deepEqual(
    j.lines.map((l) => [l.side, l.amount, l.description]),
    [
      ["debit", "1250.00", "Net pay, Ada Obi"],
      ["debit", "100.00", 'Net pay, =HYPERLINK("x")'],
      ["debit", "300.50", "Net pay, Cy, Dee"],
      ["credit", "1650.50", j.narration],
    ]
  );
  const qb = X.quickBooksCsv(j, "ymd").split("\r\n");
  assert.equal(qb[2], 'GLOAM-1796000000000,2026-11-30,Payroll Expenses,100.00,,"Net pay, =HYPERLINK(""x"")",');
  // a description that starts with = would run in a spreadsheet: the name starts it here, so check a bare one too
  const bare = X.journalForRun({ ...batch, rows: [{ ...batch.rows[1]!, name: "=1+1" }] }, { ...USDC, detail: "person", expense: "P", asset: "A" });
  assert.ok(!("error" in bare));
  assert.equal(X.quickBooksCsv(bare, "ymd").split("\r\n")[1], "GLOAM-1796000000000,2026-11-30,P,100.00,,\"Net pay, =1+1\",");
  const guarded = X.xeroCsv({ ...bare, lines: [{ ...bare.lines[0]!, description: "=1+1" }, bare.lines[1]!] }, "ymd", "Tax Exempt");
  assert.ok(guarded.includes(",'=1+1,"));
});

await test("Xero file, to the byte: debits positive, credits negative, the tax rate on every line", () => {
  const j = journal("total", { expense: "477", asset: "USDC" });
  assert.equal(
    X.xeroCsv(j, "dmy", "Tax Exempt"),
    [
      "*Narration,*Date,Description,*AccountCode,*TaxRate,*Amount,TrackingName1,TrackingOption1,TrackingName2,TrackingOption2",
      '"November payroll: net pay, 3 people, paid in USDC with Gloam",30/11/2026,"November payroll: net pay, 3 people, paid in USDC with Gloam",477,Tax Exempt,1650.50,,,,',
      '"November payroll: net pay, 3 people, paid in USDC with Gloam",30/11/2026,"November payroll: net pay, 3 people, paid in USDC with Gloam",USDC,Tax Exempt,-1650.50,,,,',
      "",
    ].join("\r\n")
  );
});

await test("nothing private in either file: no address, claim code, transaction or private note", () => {
  for (const detail of ["total", "person"] as const) {
    const j = journal(detail);
    for (const file of [X.quickBooksCsv(j, "mdy"), X.xeroCsv(j, "mdy", "Tax Exempt")]) {
      for (const secret of [ADDRESS, TICKET, TX, "November salary", "Bo Lee", "700"]) assert.ok(!file.includes(secret), secret);
    }
  }
});

await test("refused: a token that isn't a dollar stablecoin or EURC, a run nobody was paid in, one account twice", () => {
  const eth = X.journalForRun(batch, { symbol: "ETH", decimals: 18, fiat: null, detail: "total", expense: "P", asset: "A" });
  assert.ok("error" in eth && /isn't a dollar stablecoin or EURC/.test(eth.error));
  const none = X.journalForRun({ ...batch, rows: batch.rows.map((r) => ({ ...r, status: "failed" as const })) }, { ...USDC, detail: "total", expense: "P", asset: "A" });
  assert.ok("error" in none && /No one in this run has been paid/.test(none.error));
  const same = X.journalForRun(batch, { ...USDC, detail: "total", expense: "Cash", asset: "cash" });
  assert.ok("error" in same && /must be different/.test(same.error));
  // EURC is euros, kept in euros
  const eur = X.journalForRun(batch, { symbol: "EURC", decimals: 6, fiat: "EUR", detail: "total", expense: "P", asset: "A" });
  assert.ok(!("error" in eur) && eur.currency === "EUR");
});

await test("settings: defaults, kept per account, the stablecoin's account per symbol", () => {
  const d = X.readBooksSettings(null, "USD", "USDG");
  assert.deepEqual(d, {
    detail: "total",
    dateStyle: "mdy",
    quickbooks: { expense: "Payroll Expenses", asset: "USDG (Gloam)" },
    xero: { expense: "477", asset: "USDG", taxRate: "Tax Exempt" },
  });
  assert.equal(X.readBooksSettings(null, "EUR", "EURC").dateStyle, "dmy");
  assert.equal(X.readBooksSettings(null, "USD", "USDC.e").xero.asset, "USDCE");
  const saved = X.writeBooksSettings(null, "USDG", { ...d, detail: "person", quickbooks: { expense: "Wages", asset: "Crypto:USDG" } });
  const back = X.readBooksSettings(saved, "USD", "USDG");
  assert.equal(back.detail, "person");
  assert.equal(back.quickbooks.asset, "Crypto:USDG");
  // another stablecoin keeps its own default account, and the shared expense account
  const other = X.readBooksSettings(saved, "USD", "PYUSD");
  assert.equal(other.quickbooks.asset, "PYUSD (Gloam)");
  assert.equal(other.quickbooks.expense, "Wages");
  assert.deepEqual(X.readBooksSettings("{not json", "USD", "USDG"), d);
});

// ------------------------------------------------------------------ the connection

const BASE = "https://gloam.test";
const KEY = Buffer.alloc(32, 7).toString("base64url");
const OTHER_KEY = Buffer.alloc(32, 9).toString("base64url");
const SECRET = Buffer.alloc(32, 3).toString("hex");

function switchOn() {
  process.env.NEXT_PUBLIC_ACCOUNTING_CONNECT = "1";
  process.env.ACCOUNTING_TOKEN_KEY = SECRET;
  process.env.QBO_CLIENT_ID = "qbo-client";
  process.env.QBO_CLIENT_SECRET = "qbo-secret";
  process.env.QBO_REDIRECT_URI = `${BASE}/api/accounting/callback/quickbooks`;
  delete process.env.QBO_ENVIRONMENT;
  process.env.XERO_CLIENT_ID = "xero-client";
  process.env.XERO_CLIENT_SECRET = "xero-secret";
  process.env.XERO_REDIRECT_URI = `${BASE}/api/accounting/callback/xero`;
}
function switchOff() {
  for (const k of ["NEXT_PUBLIC_ACCOUNTING_CONNECT", "QBO_CLIENT_ID", "QBO_CLIENT_SECRET", "QBO_REDIRECT_URI", "XERO_CLIENT_ID", "XERO_CLIENT_SECRET", "XERO_REDIRECT_URI"]) delete process.env[k];
}

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
/** The providers, mocked: each answer by URL; every call kept. */
function mock(handler: (c: Call) => { status?: number; json?: unknown }) {
  const calls: Call[] = [];
  setBooksFetch((async (input: string | URL | Request, init?: RequestInit) => {
    const c: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? init.body : "",
    };
    calls.push(c);
    const r = handler(c);
    return new Response(r.json === undefined ? "" : JSON.stringify(r.json), {
      status: r.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch);
  return calls;
}

let tokenNo = 0;
const tokens = () => {
  tokenNo++;
  return { json: { access_token: `access-${tokenNo}`, refresh_token: `refresh-${tokenNo}`, expires_in: 3600, token_type: "bearer" } };
};

/** A QuickBooks sandbox company with Payroll Expenses and USDC (Gloam). */
function quickBooks(opts: { home?: string; accounts?: Record<string, string> } = {}) {
  const accounts = opts.accounts ?? { "Payroll Expenses": "61", "USDC (Gloam)": "92" };
  return mock((c) => {
    if (c.url.startsWith("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer")) return tokens();
    if (c.url.startsWith("https://developer.api.intuit.com/v2/oauth2/tokens/revoke")) return { json: {} };
    if (c.url.includes("/companyinfo/")) return { json: { CompanyInfo: { CompanyName: "Sandbox Company_US_1" } } };
    if (c.url.includes("/preferences")) return { json: { Preferences: { CurrencyPrefs: { HomeCurrency: { value: opts.home ?? "USD" } } } } };
    if (c.url.includes("/query?")) {
      const q = decodeURIComponent(new URL(c.url).searchParams.get("query") ?? "");
      const name = /FullyQualifiedName = '(.*)'$/.exec(q)?.[1]?.replace(/\\'/g, "'") ?? "";
      return { json: { QueryResponse: accounts[name] ? { Account: [{ Id: accounts[name] }] } : {} } };
    }
    if (c.url.includes("/journalentry")) return { json: { JournalEntry: { Id: "77", DocNumber: "x" } } };
    return { status: 404, json: { Fault: { Error: [{ Message: `unexpected ${c.url}` }] } } };
  });
}

const post = (route: { POST: (r: Request) => Promise<Response> }, path: string, body: unknown, headers: Record<string, string> = {}) =>
  route.POST(new Request(`${BASE}/api/accounting/${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }));

async function connect(provider: "quickbooks" | "xero", key = KEY) {
  const res = await post(connectRoute, "connect", { provider, key });
  assert.equal(res.status, 200);
  const url = new URL(((await res.json()) as { data: { url: string } }).data.url);
  const state = url.searchParams.get("state")!;
  const cookie = res.headers.get("set-cookie") ?? "";
  return { url, state, cookie, cookieValue: /gloam_books_state=([^;]+)/.exec(cookie)?.[1] ?? "" };
}

function callback(provider: string, query: Record<string, string>, cookie?: string) {
  const u = new URL(`${BASE}/api/accounting/callback/${provider}`);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  return callbackRoute.GET(new Request(u, { headers: cookie ? { cookie: `other=1; gloam_books_state=${cookie}` } : {} }), {
    params: Promise.resolve({ provider }),
  });
}
const outcome = (res: Response) => new URL(res.headers.get("location") ?? `${BASE}/`).searchParams.get("books");

async function connected(provider: "quickbooks" | "xero", key = KEY) {
  const s = await connect(provider, key);
  const res = await callback(provider, { code: "the-code", state: s.state, ...(provider === "quickbooks" ? { realmId: "9130350000000001" } : {}) }, s.cookieValue);
  assert.equal(outcome(res), "connected");
}

await test("switch off: every route is a 404, nothing is written, the app shows files alone", async () => {
  switchOff();
  process.env.ACCOUNTING_TOKEN_KEY = SECRET;
  const calls = mock(() => ({ status: 500 }));
  assert.equal(accountingConnectOn(), false);
  for (const v of ["1", "true", "ON", " yes "]) assert.ok(accountingConnectFrom(v));
  for (const v of [undefined, "", "0", "false", "off", "no", "enabled"]) assert.equal(accountingConnectFrom(v), false);
  assert.equal((await post(connectRoute, "connect", { provider: "quickbooks", key: KEY })).status, 404);
  assert.equal((await post(statusRoute, "status", { key: KEY })).status, 404);
  assert.equal((await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: journal("total") })).status, 404);
  assert.equal((await post(disconnectRoute, "disconnect", { provider: "quickbooks", key: KEY })).status, 404);
  assert.equal((await callback("quickbooks", { code: "c", state: "s" }, "quickbooks.s")).status, 404);
  assert.equal(memValues().length, 0);
  assert.equal(calls.length, 0);
});

await test("connect: the provider's sign-in URL, and the state in an httpOnly cookie for the callback alone", async () => {
  switchOn();
  quickBooks();
  const s = await connect("quickbooks");
  assert.equal(s.url.origin + s.url.pathname, "https://appcenter.intuit.com/connect/oauth2");
  assert.equal(s.url.searchParams.get("client_id"), "qbo-client");
  assert.equal(s.url.searchParams.get("redirect_uri"), `${BASE}/api/accounting/callback/quickbooks`);
  assert.equal(s.url.searchParams.get("scope"), "com.intuit.quickbooks.accounting");
  assert.equal(s.url.searchParams.get("response_type"), "code");
  assert.match(s.state, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(s.cookieValue, `quickbooks.${s.state}`);
  assert.match(s.cookie, /HttpOnly/i);
  assert.match(s.cookie, /Path=\/api\/accounting\/callback/);
  assert.match(s.cookie, /SameSite=lax/i);
  assert.match(s.cookie, /Secure/i);
  // the store holds the state's hash and the key sealed, never either in the clear
  const kept = booksKeys();
  assert.equal(kept.length, 1);
  assert.ok(!kept[0]![0].includes(s.state) && !kept[0]![1].includes(s.state) && !kept[0]![1].includes(KEY));
  // Xero asks for the manual journals and settings scopes
  const x = await connect("xero");
  assert.equal(x.url.searchParams.get("scope"), "offline_access accounting.manualjournals accounting.settings.read");
});

await test("connect refuses a bad key, an unknown provider, and a server that isn't set up", async () => {
  switchOn();
  assert.equal((await post(connectRoute, "connect", { provider: "quickbooks", key: "short" })).status, 400);
  assert.equal((await post(connectRoute, "connect", { provider: "sage", key: KEY })).status, 400);
  delete process.env.QBO_CLIENT_SECRET;
  assert.equal((await post(connectRoute, "connect", { provider: "quickbooks", key: KEY })).status, 503);
  switchOn();
  process.env.ACCOUNTING_TOKEN_KEY = "too-short";
  assert.equal((await post(connectRoute, "connect", { provider: "quickbooks", key: KEY })).status, 503);
  assert.equal(booksKeys().length, 0);
});

await test("callback: without this browser's cookie, with another state's or provider's, or twice, nothing happens", async () => {
  switchOn();
  const calls = quickBooks();
  const a = await connect("quickbooks");
  const b = await connect("quickbooks");
  const q = { code: "the-code", state: a.state, realmId: "9130350000000001" };
  assert.equal(outcome(await callback("quickbooks", q)), "expired", "no cookie");
  assert.equal(outcome(await callback("quickbooks", q, b.cookieValue)), "expired", "another sign-in's cookie");
  assert.equal(outcome(await callback("quickbooks", q, `xero.${a.state}`)), "expired", "another provider's");
  // a state made for QuickBooks, brought to Xero's callback: refused, and used up
  assert.equal(outcome(await callback("xero", { code: "c", state: b.state }, `xero.${b.state}`)), "expired", "state made for QuickBooks, sent to Xero");
  assert.equal(outcome(await callback("quickbooks", { ...q, state: b.state }, b.cookieValue)), "expired", "and it can't be used after");
  assert.equal(calls.filter((c) => c.url.includes("tokens/bearer")).length, 0, "no code was traded");
  const ok = await callback("quickbooks", q, a.cookieValue);
  assert.equal(ok.status, 303);
  assert.equal(outcome(ok), "connected");
  assert.equal(new URL(ok.headers.get("location")!).pathname, "/app/payroll");
  assert.match(ok.headers.get("set-cookie") ?? "", /gloam_books_state=;.*Max-Age=0/i);
  assert.equal(outcome(await callback("quickbooks", q, a.cookieValue)), "expired", "the same state again");
  const traded = calls.filter((c) => c.url.includes("tokens/bearer"));
  assert.equal(traded.length, 1);
  assert.equal(traded[0]!.headers.authorization, `Basic ${Buffer.from("qbo-client:qbo-secret").toString("base64")}`);
  assert.equal(new URLSearchParams(traded[0]!.body).get("code"), "the-code");
  assert.equal(new URLSearchParams(traded[0]!.body).get("redirect_uri"), `${BASE}/api/accounting/callback/quickbooks`);
});

await test("callback: a refused sign-in uses up the state, and a bad realm id is refused", async () => {
  switchOn();
  quickBooks();
  const a = await connect("quickbooks");
  assert.equal(outcome(await callback("quickbooks", { error: "access_denied", state: a.state }, a.cookieValue)), "denied");
  assert.equal(booksKeys().length, 0);
  const b = await connect("quickbooks");
  assert.equal(outcome(await callback("quickbooks", { code: "c", state: b.state, realmId: "1 or 1=1" }, b.cookieValue)), "failed");
  assert.equal(booksKeys().length, 0);
});

await test("tokens at rest: encrypted, bound to the browser's key, the server secret and the id", async () => {
  switchOn();
  quickBooks();
  await connected("quickbooks");
  const raw = await V.storedConnection(KEY, "quickbooks");
  assert.equal(typeof raw, "string");
  for (const plain of ["access-", "refresh-", "Sandbox Company", "9130350000000001", KEY]) assert.ok(!String(raw).includes(plain), plain);
  for (const [k] of booksKeys()) assert.ok(!k.includes(KEY));
  const c = await V.loadConnection(KEY, "quickbooks");
  assert.equal(c?.orgName, "Sandbox Company_US_1");
  assert.equal(c?.org, "9130350000000001");
  assert.equal(c?.env, "sandbox");
  // another browser's key opens nothing
  assert.equal(V.openConnection(OTHER_KEY, "quickbooks", raw), null);
  assert.equal(await V.loadConnection(OTHER_KEY, "quickbooks"), null);
  // the right key under another id (a record moved in the store) opens nothing
  assert.equal(V.openConnection(KEY, "quickbooks", raw, V.connectionId(OTHER_KEY)), null);
  // nor as the other provider
  assert.equal(V.openConnection(KEY, "xero", raw), null);
  // a copy of the store with another server secret opens nothing
  process.env.ACCOUNTING_TOKEN_KEY = Buffer.alloc(32, 4).toString("hex");
  assert.equal(await V.loadConnection(KEY, "quickbooks"), null);
  process.env.ACCOUNTING_TOKEN_KEY = SECRET;
  assert.ok(await V.loadConnection(KEY, "quickbooks"));
});

await test("status: which books are set up, and which this browser is connected to", async () => {
  switchOn();
  quickBooks();
  const before = (await (await post(statusRoute, "status", {})).json()) as { data: { providers: { provider: string; ready: boolean; connection: unknown }[] } };
  assert.deepEqual(before.data.providers.map((p) => [p.provider, p.ready, p.connection]), [["quickbooks", true, null], ["xero", true, null]]);
  await connected("quickbooks");
  const after = (await (await post(statusRoute, "status", { key: KEY })).json()) as { data: { providers: { connection: { orgName: string; env: string } | null }[] } };
  assert.equal(after.data.providers[0]!.connection?.orgName, "Sandbox Company_US_1");
  assert.equal(after.data.providers[0]!.connection?.env, "sandbox");
  assert.equal(after.data.providers[1]!.connection, null);
  const other = (await (await post(statusRoute, "status", { key: OTHER_KEY })).json()) as { data: { providers: { connection: unknown }[] } };
  assert.equal(other.data.providers[0]!.connection, null);
});

await test("post to QuickBooks: sandbox host, currency checked, accounts by name, the entry passed through and not kept", async () => {
  switchOn();
  const calls = quickBooks();
  await connected("quickbooks");
  const before = calls.length;
  const j = journal("person");
  const res = await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: j });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { data: { id: string; note: string } };
  assert.equal(body.data.id, "77");
  assert.equal(body.data.note, `Posted to QuickBooks as journal entry ${j.ref}.`);
  const used = calls.slice(before);
  assert.ok(used.every((c) => c.url.startsWith(`${QBO_SANDBOX_API}/v3/company/9130350000000001/`)), "sandbox only");
  assert.ok(used.every((c) => c.headers.authorization === "Bearer access-" + tokenNo));
  const sent = JSON.parse(used.find((c) => c.url.includes("/journalentry"))!.body) as {
    DocNumber: string;
    TxnDate: string;
    Line: { Amount: number; Description: string; JournalEntryLineDetail: { PostingType: string; AccountRef: { value: string } } }[];
  };
  assert.equal(sent.DocNumber, j.ref);
  assert.equal(sent.TxnDate, "2026-11-30");
  assert.deepEqual(
    sent.Line.map((l) => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount]),
    [
      ["Debit", "61", 1250],
      ["Debit", "61", 100],
      ["Debit", "61", 300.5],
      ["Credit", "92", 1650.5],
    ]
  );
  // nothing of the entry stays on the server
  for (const [, v] of memValues()) for (const s of ["Ada Obi", "Cy, Dee", "1650.50", "November payroll"]) assert.ok(!v.includes(s), s);
});

await test("post to QuickBooks: books in another currency, or an account it doesn't have: nothing posted", async () => {
  switchOn();
  let calls = quickBooks({ home: "GBP" });
  await connected("quickbooks");
  let res = await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: journal("total") });
  assert.equal(res.status, 502);
  assert.match(((await res.json()) as { error: { message: string } }).error.message, /keeps its books in GBP, and this run is in USD\. Nothing was posted or converted/);
  assert.equal(calls.filter((c) => c.url.includes("/journalentry")).length, 0);
  calls = quickBooks({ accounts: { "Payroll Expenses": "61" } });
  res = await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: journal("total") });
  assert.match(((await res.json()) as { error: { message: string } }).error.message, /no account named "USDC \(Gloam\)"/);
  assert.equal(calls.filter((c) => c.url.includes("/journalentry")).length, 0);
  // a quote in an account name stays inside the query
  calls = quickBooks({ accounts: { "Payroll Expenses": "61", "Ada's USDC": "93" } });
  res = await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: journal("total", { asset: "Ada's USDC" }) });
  assert.equal(res.status, 200);
  assert.ok(calls.some((c) => decodeURIComponent(c.url).includes("FullyQualifiedName = 'Ada\\'s USDC'")));
});

await test("an entry that doesn't balance, or a malformed one, is refused before anything is called", async () => {
  switchOn();
  const calls = quickBooks();
  await connected("quickbooks");
  const before = calls.length;
  const j = journal("total");
  const bad = [
    { ...j, lines: [j.lines[0]!, { ...j.lines[1]!, amount: "1650.49" }] },
    { ...j, lines: [j.lines[0]!] },
    { ...j, lines: [j.lines[0]!, { ...j.lines[1]!, amount: "1650.5" }] },
    { ...j, currency: "GBP" },
    { ...j, date: "30/11/2026" },
    { ...j, ref: "x".repeat(22) },
  ];
  for (const b of bad) {
    assert.ok("error" in readJournal(b));
    assert.equal((await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: b })).status, 400);
  }
  assert.equal(calls.length, before);
});

await test("refresh: an access token near its end is renewed first, and the new refresh token kept", async () => {
  switchOn();
  const calls = quickBooks();
  await connected("quickbooks");
  const first = await V.loadConnection(KEY, "quickbooks");
  setBooksClock(() => first!.accessUntil - 30_000);
  const res = await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: journal("total") });
  assert.equal(res.status, 200);
  const refreshed = calls.filter((c) => c.url.includes("tokens/bearer") && new URLSearchParams(c.body).get("grant_type") === "refresh_token");
  assert.equal(refreshed.length, 1);
  assert.equal(new URLSearchParams(refreshed[0]!.body).get("refresh_token"), first!.refresh);
  const now = await V.loadConnection(KEY, "quickbooks");
  assert.notEqual(now!.refresh, first!.refresh, "the rotated refresh token is the one kept");
  assert.equal(now!.access, `access-${tokenNo}`);
});

await test("refresh: a 401 mid-post refreshes once and retries", async () => {
  switchOn();
  let rejected = false;
  const calls = mock((c) => {
    if (c.url.includes("tokens/bearer")) return tokens();
    if (c.url.includes("/companyinfo/")) return { json: { CompanyInfo: { CompanyName: "Co" } } };
    if (c.url.includes("/preferences")) {
      if (!rejected) {
        rejected = true;
        return { status: 401, json: { Fault: { Error: [{ Message: "AuthenticationFailed" }] } } };
      }
      return { json: { Preferences: { CurrencyPrefs: { HomeCurrency: { value: "USD" } } } } };
    }
    if (c.url.includes("/query?")) return { json: { QueryResponse: { Account: [{ Id: "1" }] } } };
    if (c.url.includes("/journalentry")) return { json: { JournalEntry: { Id: "78" } } };
    return { status: 404 };
  });
  await connected("quickbooks");
  const res = await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: journal("total") });
  assert.equal(res.status, 200);
  assert.equal(calls.filter((c) => new URLSearchParams(c.body).get("grant_type") === "refresh_token").length, 1);
});

await test("refresh refused: the connection is dropped and the app is told to connect again", async () => {
  switchOn();
  quickBooks();
  await connected("quickbooks");
  const c = await V.loadConnection(KEY, "quickbooks");
  setBooksClock(() => c!.accessUntil + 1);
  mock((call) => (call.url.includes("tokens/bearer") ? { status: 400, json: { error: "invalid_grant" } } : { status: 500 }));
  const res = await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: journal("total") });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { error: { message: string; reconnect?: boolean } };
  assert.equal(body.error.reconnect, true);
  assert.equal(await V.loadConnection(KEY, "quickbooks"), null);
  const again = await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: journal("total") });
  assert.equal(again.status, 409);
});

/** A Xero organisation (the Demo Company), in USD. */
function xero(opts: { base?: string } = {}) {
  return mock((c) => {
    if (c.url === "https://identity.xero.com/connect/token") return tokens();
    if (c.url === "https://identity.xero.com/connect/revocation") return { status: 200 };
    if (c.url === "https://api.xero.com/connections")
      return {
        json: [
          { tenantId: "old-tenant", tenantType: "ORGANISATION", tenantName: "Older Org", createdDateUtc: "2026-01-01T00:00:00" },
          { tenantId: "demo-tenant", tenantType: "ORGANISATION", tenantName: "Demo Company (US)", createdDateUtc: "2026-12-11T09:00:00" },
        ],
      };
    if (c.url.endsWith("/api.xro/2.0/Organisation")) return { json: { Organisations: [{ BaseCurrency: opts.base ?? "USD" }] } };
    if (c.url.endsWith("/api.xro/2.0/ManualJournals")) return { json: { ManualJournals: [{ ManualJournalID: "mj-1", Status: "DRAFT" }] } };
    return { status: 404, json: { Message: `unexpected ${c.url}` } };
  });
}

await test("Xero: connect picks the organisation just connected; post saves a draft manual journal", async () => {
  switchOn();
  const calls = xero();
  await connected("xero");
  const c = await V.loadConnection(KEY, "xero");
  assert.equal(c?.org, "demo-tenant");
  assert.equal(c?.orgName, "Demo Company (US)");
  const before = calls.length;
  const res = await post(postRoute, "post", { provider: "xero", key: KEY, journal: journal("total", { expense: "477", asset: "USDC" }) });
  assert.equal(res.status, 200);
  assert.match(((await res.json()) as { data: { note: string } }).data.note, /draft manual journal/);
  const used = calls.slice(before);
  assert.ok(used.every((x) => x.headers["xero-tenant-id"] === "demo-tenant"));
  const put = used.find((x) => x.url.endsWith("/ManualJournals"))!;
  assert.equal(put.method, "PUT");
  const mj = (JSON.parse(put.body) as { ManualJournals: { Status: string; Date: string; LineAmountTypes: string; JournalLines: { LineAmount: number; AccountCode: string }[] }[] }).ManualJournals[0]!;
  assert.equal(mj.Status, "DRAFT");
  assert.equal(mj.Date, "2026-11-30");
  assert.equal(mj.LineAmountTypes, "NoTax");
  assert.deepEqual(mj.JournalLines.map((l) => [l.AccountCode, l.LineAmount]), [["477", 1650.5], ["USDC", -1650.5]]);
  // an organisation in another currency gets nothing
  const eur = xero({ base: "EUR" });
  const r2 = await post(postRoute, "post", { provider: "xero", key: KEY, journal: journal("total") });
  assert.match(((await r2.json()) as { error: { message: string } }).error.message, /keeps its books in EUR/);
  assert.equal(eur.filter((x) => x.url.endsWith("/ManualJournals")).length, 0);
});

await test("disconnect: revoked at the provider and deleted here; deleted here even when the revoke fails", async () => {
  switchOn();
  let calls = quickBooks();
  await connected("quickbooks");
  const conn = await V.loadConnection(KEY, "quickbooks");
  let res = await post(disconnectRoute, "disconnect", { provider: "quickbooks", key: KEY });
  assert.deepEqual(((await res.json()) as { data: unknown }).data, { deleted: true, revoked: true });
  const revoke = calls.find((c) => c.url.startsWith("https://developer.api.intuit.com/v2/oauth2/tokens/revoke"))!;
  assert.deepEqual(JSON.parse(revoke.body), { token: conn!.refresh });
  assert.equal(await V.storedConnection(KEY, "quickbooks"), null);
  assert.equal(booksKeys().length, 0);

  calls = xero();
  await connected("xero");
  const x = await V.loadConnection(KEY, "xero");
  mock(() => ({ status: 503 }));
  res = await post(disconnectRoute, "disconnect", { provider: "xero", key: KEY });
  assert.deepEqual(((await res.json()) as { data: unknown }).data, { deleted: true, revoked: false });
  assert.equal(await V.storedConnection(KEY, "xero"), null);
  assert.ok(x);
  // posting after a disconnect asks to connect again
  quickBooks();
  assert.equal((await post(postRoute, "post", { provider: "quickbooks", key: KEY, journal: journal("total") })).status, 409);
});

await test("production QuickBooks only when asked; the sandbox is the default", async () => {
  switchOn();
  const { providerConfig } = await import("../src/lib/accounting/providers");
  assert.equal(providerConfig("quickbooks")!.apiBase, QBO_SANDBOX_API);
  process.env.QBO_ENVIRONMENT = "production";
  assert.equal(providerConfig("quickbooks")!.apiBase, "https://quickbooks.api.intuit.com");
  delete process.env.QBO_ENVIRONMENT;
});

await test("switch off in the app: the dialog never calls the connection routes, and offers the files", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(fileURLToPath(new URL("../src/components/app/payroll/BooksDialog.tsx", import.meta.url)), "utf8");
  assert.ok(src.includes("const connectOn = accountingConnectOn() && !demo;"));
  assert.ok(/useEffect\(\(\) => \{\s*if \(!connectOn\) return;\s*let live = true;\s*booksStatus\(\)/.test(src), "status is asked only with the switch on");
  assert.ok(src.includes("{connectOn && ("), "the connect panel shows only with the switch on");
  assert.ok(src.includes("Download for {BOOKS_PRODUCTS[product]}"));
  // the files are built in the browser: the export module calls nothing
  const lib = readFileSync(fileURLToPath(new URL("../src/lib/accountingExport.ts", import.meta.url)), "utf8");
  assert.ok(!/\bfetch\(|XMLHttpRequest|sendBeacon/.test(lib));
});

setBooksFetch(null);
switchOff();
console.log(`\n${passed} accounting checks passed`);
