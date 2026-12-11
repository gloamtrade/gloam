/**
 * Self-test: a partner's profile (site and X) and logo.
 *
 *  - an X profile is kept as its handle from "@handle", "handle" or a profile link,
 *    and anything else (another site, a post, a page of X's own, Gloam's handle) is
 *    refused; a website must be a public name, never an IP address or a local name
 *  - an image counts by its own bytes: PNG, JPEG, WebP, GIF and ICO of 16 to 4096
 *    pixels a side and up to 256 KB, never SVG or anything else, whatever type
 *    the upload or the server names
 *  - the logo is kept apart from the partner record (as approvals are), served only
 *    to its own account and to an admin, as the type its bytes were checked to be,
 *    with nosniff and a policy that runs nothing; stored bytes that no longer match
 *    are not served
 *  - fetching is https only on the standard port, never an IP address or a local
 *    name, each redirect checked again and at most three; it is capped in size and
 *    time, takes only the type asked for, and a page is read only up to its </head>
 *  - the logo search takes the X profile picture (from X's page, else the public
 *    mirror's API, only from X's own image host), else the site's own icon, and
 *    logs codes only, never a handle or an address
 *  - an admin can hide a test account: it leaves the program's totals and keeps
 *    working; removing an account drops its logo and the hidden mark
 *
 * Uses the in-process store and a fake web: nothing reaches any chain or host.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-partner-profile.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";

const stubs: Record<string, string> = {
  "server-only": fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url)),
  "next/headers": fileURLToPath(new URL("./next-headers-stub.cjs", import.meta.url)),
};
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolveFilename = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return stubs[req] ?? resolveFilename.call(this, req, ...rest);
};

process.env.GLOAM_PARTNERS_STORE = "memory";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.GLOAM_API_KEY_PEPPER;
delete process.env.GLOAM_PARTNER_SESSION_SECRET;
const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "test";
env.ADMIN_ACCESS_CODE = "a-long-random-admin-code-for-the-profile-selftest";

const { resetMemoryKv, kv1, k } = await import("../src/lib/partnersKv");
const P = await import("../src/lib/partners");
const LG = await import("../src/lib/partnerLogo");
const F = await import("../src/lib/partnerLogoFetch");
const { guardedLookup } = await import("../src/lib/relay/webhook");
const { removePartner } = await import("../src/lib/partnerRemove");
const { hitRateLimit } = await import("../src/lib/mcpRemote/rateLimit");
const { getNetwork } = await import("../src/lib/networks");
const { createSession, SESSION_COOKIE } = await import("../src/lib/partnersAuth");
const { createAdminSession, ADMIN_COOKIE } = await import("../src/lib/adminAuth");
const { PUT: accountPut } = await import("../src/app/api/partners/account/route");
const { POST: logoPost } = await import("../src/app/api/partners/logo/route");
const { GET: logoGet } = await import("../src/app/api/partners/logo/[id]/route");
const { POST: adminPost, GET: adminGet } = await import("../src/app/api/partners/admin/route");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

// ---------------------------------------------------------------- images

const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16le = (n: number) => [n & 255, (n >>> 8) & 255];
const u24le = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const bytes = (...parts: number[][]) => new Uint8Array(parts.flat());
const pad = (b: Uint8Array, n = 64) => new Uint8Array([...b, ...new Array(n).fill(0)]);

const png = (w: number, h: number) => pad(bytes([0x89], ascii("PNG"), [0x0d, 0x0a, 0x1a, 0x0a], u32be(13), ascii("IHDR"), u32be(w), u32be(h), [8, 6, 0, 0, 0]));
const gif = (w: number, h: number) => pad(bytes(ascii("GIF89a"), u16le(w), u16le(h), [0, 0, 0]));
// SOI, an APP0 segment, then SOF0 with height then width
const jpeg = (w: number, h: number) =>
  pad(bytes([0xff, 0xd8], [0xff, 0xe0, 0x00, 0x10], ascii("JFIF"), [0, 1, 1, 0, 0, 1, 0, 1, 0, 0], [0xff, 0xc0, 0x00, 0x11, 0x08], [h >> 8, h & 255, w >> 8, w & 255], [3]));
const webp = (w: number, h: number) => pad(bytes(ascii("RIFF"), u32be(0), ascii("WEBP"), ascii("VP8X"), u32be(10), [0, 0, 0, 0], u24le(w - 1), u24le(h - 1)));
const ico = (w: number, h: number) => pad(bytes([0, 0, 1, 0], u16le(1), [w % 256, h % 256, 0, 0], u16le(1), u16le(32), u32be(0), u32be(22)));
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>');
const dataUrl = (b: Uint8Array, type = "image/png") => `data:${type};base64,${Buffer.from(b).toString("base64")}`;

// ---------------------------------------------------------------- a fake web

type Reply = { status?: number; type?: string; body?: Uint8Array | string; headers?: Record<string, string>; chunks?: (Uint8Array | string)[]; hang?: boolean; fail?: string };
function web(routes: Record<string, Reply>) {
  const asked: string[] = [];
  let read = 0;
  const get: import("../src/lib/partnerLogoFetch").Getter = async (url, signal) => {
    asked.push(url.toString());
    const r = routes[url.toString()];
    if (!r) return { status: 404, headers: {}, body: (async function* () {})(), cancel() {} };
    if (r.fail) throw new Error(r.fail);
    if (r.hang) {
      // a real socket keeps the process up while it waits; AbortSignal.timeout's own timer does not
      const keep = setInterval(() => {}, 1_000);
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => (clearInterval(keep), reject(new Error("aborted"))), { once: true })
      );
    }
    const chunks = r.chunks ?? [r.body ?? ""];
    const headers: Record<string, string> = { ...(r.type ? { "content-type": r.type } : {}), ...(r.headers ?? {}) };
    return {
      status: r.status ?? 200,
      headers,
      body: (async function* () {
        for (const c of chunks) {
          read++;
          yield typeof c === "string" ? new TextEncoder().encode(c) : c;
        }
      })(),
      cancel() {},
    };
  };
  return { get, asked, reads: () => read };
}
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof F.LogoFetchError ? e.code : e instanceof P.PartnerError ? e.code : `other:${(e as Error).message}`;
  }
};

// ---------------------------------------------------------------- requests

const HOST = "localhost:3121";
const ORIGIN = `http://${HOST}`;
const jar = globalThis as { __testCookies?: Record<string, string> };
const asAdmin = () => (jar.__testCookies = { [ADMIN_COOKIE]: createAdminSession()! });
const asNobody = () => (jar.__testCookies = {});
const wallet = () => privateKeyToAccount(generatePrivateKey()).address;
const sessionOf = (owner: Address) => `${SESSION_COOKIE}=${encodeURIComponent(createSession(owner, HOST)!)}`;

function req(path: string, init: { method?: string; body?: unknown; cookie?: string; origin?: string; ip?: string } = {}) {
  const headers: Record<string, string> = { "x-forwarded-host": HOST, "x-forwarded-for": init.ip ?? "198.51.100.30" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.cookie) headers.cookie = init.cookie;
  if (init.method && init.method !== "GET") headers.origin = init.origin ?? ORIGIN;
  return new Request(`${ORIGIN}${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}
type Envelope = { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } };
const json = async (res: Response) => (await res.json()) as Envelope;
const logoOf = (id: string, cookie?: string, v?: string) =>
  logoGet(req(`/api/partners/logo/${id}${v ? `?v=${v}` : ""}`, { cookie }) as never, { params: Promise.resolve({ id }) });

resetMemoryKv();

// ---------------------------------------------------------------- X and website

await test("an X profile is kept as its handle, from a handle or a profile link", () => {
  for (const [raw, want] of [
    ["@acme_pay", "acme_pay"],
    ["acme", "acme"],
    ["  @Acme  ", "Acme"],
    ["https://x.com/acme", "acme"],
    ["http://twitter.com/acme/", "acme"],
    ["x.com/acme", "acme"],
    ["https://www.x.com/acme?s=20", "acme"],
    ["https://mobile.twitter.com/@acme", "acme"],
  ] as const) {
    assert.equal(P.cleanXHandle(raw), want, raw);
  }
  assert.equal(P.cleanXHandle(""), null);
  assert.equal(P.cleanXHandle(null), null);
  assert.equal(P.cleanXHandle(undefined), null);
});

await test("anything else is refused as an X profile", () => {
  for (const raw of [
    "https://evil.example/acme",
    "https://x.com/acme/status/1",
    "https://x.com/home",
    "x.com/i",
    "x.com/",
    "acme pay",
    "a_handle_of_16ch",
    "acme!",
    "https://user:pw@x.com/acme",
    "gloamtrade",
    "@GloamTrade",
    42,
  ]) {
    assert.throws(() => P.cleanXHandle(raw), (e: unknown) => e instanceof P.PartnerError && e.code === "bad_x", String(raw));
  }
});

await test("a website is a public name: no IP address, local name or odd scheme", () => {
  assert.equal(P.cleanWebsite("acme.com"), "https://acme.com");
  assert.equal(P.cleanWebsite("https://acme.com/"), "https://acme.com");
  assert.equal(P.cleanWebsite("https://app.acme.co.uk/pay"), "https://app.acme.co.uk/pay");
  assert.equal(P.cleanWebsite(""), null);
  for (const raw of [
    "https://127.0.0.1",
    "https://10.0.0.8/admin",
    "http://169.254.169.254/latest",
    "https://[::1]",
    "https://localhost:3000",
    "https://printer.local",
    "https://db.internal",
    "https://router.home.arpa",
    "https://acme",
    "https://acme.123",
    "ftp://acme.com",
    "javascript:alert(1)",
    "https://me:pw@acme.com",
  ]) {
    assert.throws(() => P.cleanWebsite(raw), (e: unknown) => e instanceof P.PartnerError && e.code === "bad_website", raw);
  }
});

// ---------------------------------------------------------------- images

await test("an image is read from its own bytes", () => {
  assert.deepEqual(LG.sniffImage(png(400, 300)), { type: "image/png", width: 400, height: 300 });
  assert.deepEqual(LG.sniffImage(gif(64, 48)), { type: "image/gif", width: 64, height: 48 });
  assert.deepEqual(LG.sniffImage(jpeg(512, 256)), { type: "image/jpeg", width: 512, height: 256 });
  assert.deepEqual(LG.sniffImage(webp(180, 180)), { type: "image/webp", width: 180, height: 180 });
  assert.deepEqual(LG.sniffImage(ico(48, 48)), { type: "image/x-icon", width: 48, height: 48 });
  assert.deepEqual(LG.sniffImage(ico(256, 256)), { type: "image/x-icon", width: 256, height: 256 }, "0 in an ICO entry is 256");
  assert.equal(LG.sniffImage(svg), null, "SVG is never kept");
  assert.equal(LG.sniffImage(new TextEncoder().encode("<!doctype html><html><head></head></html>")), null);
  assert.equal(LG.sniffImage(new Uint8Array(4)), null);
});

await test("a logo is 16 to 4096 pixels a side and at most 256 KB", () => {
  assert.equal(LG.logoProblem(png(400, 400)), null);
  assert.equal(LG.logoProblem(jpeg(16, 16)), null);
  assert.match(LG.logoProblem(png(8, 8))!, /too small/);
  assert.match(LG.logoProblem(png(5000, 100))!, /too large/);
  assert.match(LG.logoProblem(svg)!, /PNG, JPEG, WebP or GIF/);
  assert.match(LG.logoProblem(new Uint8Array(0))!, /empty/);
  const big = new Uint8Array(LG.LOGO_MAX_BYTES + 1);
  big.set(png(400, 400));
  assert.match(LG.logoProblem(big)!, /256 KB/);
});

await test("an upload is a data URL or base64; its named type is not trusted", () => {
  assert.deepEqual(LG.decodeUpload(dataUrl(png(64, 64))), png(64, 64));
  assert.deepEqual(LG.decodeUpload(Buffer.from(gif(32, 32)).toString("base64")), gif(32, 32));
  // an SVG named as a PNG decodes, and is then refused by its bytes
  assert.equal(LG.logoProblem(LG.decodeUpload(dataUrl(svg, "image/png"))), "Use a PNG, JPEG, WebP or GIF image.");
  for (const raw of [42, "", "data:image/png;base64,", "not base64 at all!", "A".repeat(LG.LOGO_MAX_BYTES * 2)]) {
    assert.throws(() => LG.decodeUpload(raw), (e: unknown) => e instanceof P.PartnerError && e.code === "bad_image", String(raw).slice(0, 20));
  }
});

// ---------------------------------------------------------------- storage

const owner = wallet();
const acme = await P.upsertPartner(owner, { name: "Acme Test", website: "https://acme.example", x: "@acme_pay" });

await test("a partner keeps its X handle and website", async () => {
  assert.equal(acme.x, "acme_pay");
  assert.equal(acme.website, "https://acme.example");
  const again = await P.upsertPartner(owner, { name: "Acme Test" });
  assert.equal(again.x, "acme_pay", "a save without x keeps it");
  assert.equal((await P.upsertPartner(owner, { x: "" })).x ?? null, null, "an empty x clears it");
  assert.equal((await P.upsertPartner(owner, { x: "https://x.com/acme_pay" })).x, "acme_pay");
});

await test("a logo is kept apart from the partner record, and read back as checked", async () => {
  assert.equal(await LG.readLogo(acme.id), null);
  const meta = await LG.setLogo(acme.id, png(400, 400), "x", 1_700_000_000_000);
  assert.deepEqual({ ...meta, version: meta.version.length }, { source: "x", version: 12, type: "image/png", width: 400, height: 400, at: 1_700_000_000_000 });
  const got = await LG.readLogo(acme.id);
  assert.deepEqual(new Uint8Array(got!.bytes), png(400, 400));
  const p = (await P.getPartner(acme.id))!;
  assert.equal(p.logo?.version, meta.version);
  assert.equal(P.partnerView(p).logo?.url, `/api/partners/logo/${acme.id}?v=${meta.version}`);
  // the record itself never holds the logo, the hidden mark or the approvals
  await P.setHidden(acme.id, true);
  const record = JSON.parse(String(await kv1(["GET", k("partner", acme.id)]))) as Record<string, unknown>;
  for (const field of ["logo", "hidden", "relayApproved", "approvedName"]) assert.equal(field in record, false, field);
  assert.equal((await P.getPartner(acme.id))!.hidden, true);
  await P.setHidden(acme.id, false);
  assert.equal((await P.getPartner(acme.id))!.hidden ?? false, false);
  // the same bytes are the same version; new bytes a new one
  assert.equal((await LG.setLogo(acme.id, png(400, 400), "site")).version, meta.version);
  assert.notEqual((await LG.setLogo(acme.id, png(401, 400), "site")).version, meta.version);
});

await test("stored bytes that no longer match their meta are not served", async () => {
  await LG.setLogo(acme.id, png(200, 200), "upload");
  await kv1(["SET", k("logo", acme.id), JSON.stringify({ type: "image/png", data: Buffer.from(svg).toString("base64") })]);
  assert.equal(await LG.readLogo(acme.id), null);
  await kv1(["SET", k("logo", acme.id), JSON.stringify({ type: "image/gif", data: Buffer.from(gif(200, 200)).toString("base64") })]);
  assert.equal(await LG.readLogo(acme.id), null, "a type other than the meta's");
  await LG.clearLogo(acme.id);
  assert.equal(await LG.readLogo(acme.id), null);
  assert.equal((await P.getPartner(acme.id))!.logo ?? null, null);
  await assert.rejects(LG.setLogo(acme.id, svg, "upload"), (e: unknown) => e instanceof P.PartnerError && e.code === "bad_image");
});

// ---------------------------------------------------------------- fetching

await test("only a public https URL on the standard port is fetched", () => {
  assert.equal(F.fetchUrlProblem("https://acme.example/icon.png"), null);
  assert.equal(F.fetchUrlProblem("https://acme.example:443/icon.png"), null);
  for (const [url, want] of [
    ["http://acme.example/icon.png", "not_https"],
    ["file:///etc/passwd", "not_https"],
    ["https://a:b@acme.example/", "login_in_url"],
    ["https://acme.example:8443/", "port"],
    ["https://127.0.0.1/", "ip_address"],
    ["https://[::1]/", "ip_address"],
    ["https://169.254.169.254/latest/meta-data", "ip_address"],
    ["https://2130706433/", "ip_address"],
    ["https://localhost/", "local_name"],
    ["https://metadata/", "local_name"],
    ["https://box.local/", "local_name"],
    ["https://db.internal/", "local_name"],
    ["https://acme.example./", "local_name"],
    ["not a url", "not_a_url"],
  ] as const) {
    assert.equal(F.fetchUrlProblem(url), want, url);
  }
});

await test("each redirect is checked again, three at most", async () => {
  const w = web({
    "https://a.example/1": { status: 302, headers: { location: "https://b.example/2" } },
    "https://b.example/2": { status: 301, headers: { location: "/3" } },
    "https://b.example/3": { status: 307, headers: { location: "https://c.example/logo.png" } },
    "https://c.example/logo.png": { type: "image/png", body: png(64, 64) },
    "https://to-http.example/": { status: 302, headers: { location: "http://c.example/logo.png" } },
    "https://to-ip.example/": { status: 302, headers: { location: "https://10.1.2.3/logo.png" } },
    "https://to-local.example/": { status: 302, headers: { location: "https://localhost/logo.png" } },
    "https://to-port.example/": { status: 302, headers: { location: "https://c.example:2375/logo.png" } },
    "https://no-location.example/": { status: 302 },
    "https://loop.example/": { status: 302, headers: { location: "https://loop.example/" } },
  });
  const got = await F.fetchPublic("https://a.example/1", "image", { get: w.get });
  assert.equal(got.type, "image/png");
  assert.equal(got.url.toString(), "https://c.example/logo.png");
  assert.equal(await code(F.fetchPublic("https://to-http.example/", "image", { get: w.get })), "not_https");
  assert.equal(await code(F.fetchPublic("https://to-ip.example/", "image", { get: w.get })), "ip_address");
  assert.equal(await code(F.fetchPublic("https://to-local.example/", "image", { get: w.get })), "local_name");
  assert.equal(await code(F.fetchPublic("https://to-port.example/", "image", { get: w.get })), "port");
  assert.equal(await code(F.fetchPublic("https://no-location.example/", "image", { get: w.get })), "status_302");
  assert.equal(await code(F.fetchPublic("https://loop.example/", "image", { get: w.get })), "too_many_redirects");
  // the refused hops were never asked for
  assert.equal(w.asked.some((u) => u.startsWith("http:") || u.includes("10.1.2.3") || u.includes("localhost") || u.includes(":2375")), false);
  assert.equal(w.asked.filter((u) => u === "https://loop.example/").length, 4, "the first ask and three redirects");
});

await test("only the type asked for, within its size", async () => {
  const w = web({
    "https://a.example/page-as-image": { type: "text/html", body: "<html></html>" },
    "https://a.example/svg": { type: "image/svg+xml", body: svg },
    "https://a.example/declared-big": { type: "image/png", headers: { "content-length": String(LG.LOGO_MAX_BYTES + 1) }, body: png(64, 64) },
    "https://a.example/streamed-big": { type: "image/png", chunks: [png(64, 64), new Uint8Array(LG.LOGO_MAX_BYTES)] },
    "https://a.example/404": { status: 404, type: "text/html" },
    "https://a.example/json-as-html": { type: "application/json", body: "{}" },
    "https://a.example/private": { fail: "It resolves to a private address." },
    "https://a.example/refused": { fail: "connect ECONNREFUSED" },
  });
  assert.equal(await code(F.fetchPublic("https://a.example/page-as-image", "image", { get: w.get })), "wrong_type");
  assert.equal(await code(F.fetchPublic("https://a.example/json-as-html", "html", { get: w.get })), "wrong_type");
  assert.equal(await code(F.fetchPublic("https://a.example/declared-big", "image", { get: w.get })), "too_large");
  assert.equal(await code(F.fetchPublic("https://a.example/streamed-big", "image", { get: w.get })), "too_large");
  assert.equal(await code(F.fetchPublic("https://a.example/404", "html", { get: w.get })), "status_404");
  assert.equal(await code(F.fetchPublic("https://a.example/private", "image", { get: w.get })), "private_address");
  assert.equal(await code(F.fetchPublic("https://a.example/refused", "image", { get: w.get })), "unreachable");
  // an SVG served as an image fetches, and is then not a logo by its bytes
  const s = await F.fetchPublic("https://a.example/svg", "image", { get: w.get });
  assert.notEqual(LG.logoProblem(s.bytes), null);
});

await test("a page is read only up to its </head>", async () => {
  const w = web({
    "https://a.example/": {
      type: "text/html; charset=utf-8",
      chunks: ['<html><head><link rel="icon" href="/i.png"></he', "ad><body>", "x".repeat(1000), "y".repeat(1000)],
    },
  });
  const page = await F.fetchPublic("https://a.example/", "html", { get: w.get });
  assert.equal(w.reads(), 2, "stopped at the chunk that closed the head, split across two");
  assert.match(page.bytes.toString(), /<\/head>/);
  assert.equal(page.type, "text/html");
});

await test("a slow host runs out of time, and a spent budget asks nothing", async () => {
  const w = web({ "https://slow.example/": { hang: true, type: "image/png" } });
  let t = 0;
  const started = Date.now();
  assert.equal(await code(F.fetchPublic("https://slow.example/", "image", { get: w.get, deadline: Date.now() + 60 })), "timeout");
  assert.ok(Date.now() - started < 2_000, "the per-search budget cut it short");
  const before = w.asked.length;
  assert.equal(await code(F.fetchPublic("https://slow.example/", "image", { get: w.get, deadline: 100, now: () => (t += 1000) })), "timeout");
  assert.equal(w.asked.length, before, "nothing asked once the budget is spent");
});

await test("the connection's lookup refuses a name that points somewhere private", async () => {
  const err = await new Promise<Error | null>((resolve) => guardedLookup("localhost", { all: true }, (e) => resolve(e)));
  assert.match(String(err?.message), /private address/);
});

await test("only an X profile picture on X's own image host is taken, at 400 by 400", () => {
  assert.equal(
    F.xPictureUrl("https://pbs.twimg.com/profile_images/1234567890/AbC-d_e_normal.jpg"),
    "https://pbs.twimg.com/profile_images/1234567890/AbC-d_e_400x400.jpg"
  );
  assert.equal(F.xPictureUrl("https://pbs.twimg.com/profile_images/1/x_200x200.png?foo=1"), "https://pbs.twimg.com/profile_images/1/x_400x400.png");
  for (const raw of [
    "http://pbs.twimg.com/profile_images/1/x_normal.jpg",
    "https://pbs.twimg.com.evil.example/profile_images/1/x.jpg",
    "https://pbs.twimg.com/profile_banners/1/1500x500",
    "https://abs.twimg.com/sticky/default_profile_images/default_profile_400x400.png",
    "https://pbs.twimg.com:8443/profile_images/1/x.jpg",
    "https://pbs.twimg.com/profile_images/1/../../media/x.jpg",
    "javascript:alert(1)",
    42,
  ]) {
    assert.equal(F.xPictureUrl(raw), null, String(raw));
  }
});

await test("a site's icons, best first, https only, never SVG", () => {
  const html = `<!doctype html><html><head>
    <link rel="icon" href="/favicon-32.png" sizes="32x32">
    <link rel="icon" type="image/svg+xml" href="/icon.svg">
    <link rel="mask-icon" href="/mask.svg">
    <meta property="og:image" content="https://cdn.acme.example/og.png?v=1&amp;w=1200">
    <link rel="icon" href="/icon-192.png" sizes="192x192">
    <link rel="apple-touch-icon" href="http://acme.example/apple.png">
    <link rel="icon" href="http://other.example/icon.png" sizes="512x512">
    <link rel="icon" href="data:image/png;base64,AAAA">
    </head><body><link rel="icon" href="/after-head.png"></body></html>`;
  assert.deepEqual(F.siteLogoCandidates(html, new URL("https://acme.example/")), [
    "https://acme.example/apple.png",
    "https://acme.example/icon-192.png",
    "https://cdn.acme.example/og.png?v=1&w=1200",
    "https://acme.example/favicon-32.png",
    "https://acme.example/apple-touch-icon.png",
    "https://acme.example/favicon.ico",
  ]);
  assert.equal(F.siteHome("http://acme.example"), "https://acme.example");
  assert.equal(F.siteHome("https://acme.example/app"), "https://acme.example/app");
  assert.equal(F.siteHome("https://localhost"), null);
});

const PIC = "https://pbs.twimg.com/profile_images/42/acme_400x400.jpg";
const xPage = (content: string) => ({ type: "text/html", body: `<html><head><meta property="og:image" content="${content}"></head></html>` });
const signInWall = { type: "text/html", body: "<html><head><title>X</title></head></html>" };

await test("the logo search takes the X picture from X's own page", async () => {
  const w = web({
    "https://x.com/acme_pay": xPage("https://pbs.twimg.com/profile_images/42/acme_normal.jpg"),
    [PIC]: { type: "image/jpeg", body: jpeg(400, 400) },
  });
  const r = await F.findLogo({ x: "acme_pay", website: "https://acme.example" }, { get: w.get });
  assert.equal(r.found?.source, "x");
  assert.deepEqual(new Uint8Array(r.found!.bytes), jpeg(400, 400));
  assert.equal(w.asked.some((u) => u.includes("acme.example")), false, "the site is not asked once X answered");
});

await test("when X's page is a sign-in wall, the public mirror's API is asked for the same picture", async () => {
  const w = web({
    "https://x.com/acme_pay": signInWall,
    "https://api.fxtwitter.com/acme_pay": { type: "application/json", body: JSON.stringify({ code: 200, user: { screen_name: "Acme_Pay", avatar_url: "https://pbs.twimg.com/profile_images/42/acme_normal.jpg" } }) },
    [PIC]: { type: "image/jpeg", body: jpeg(400, 400) },
  });
  const r = await F.findLogo({ x: "acme_pay", website: null }, { get: w.get });
  assert.equal(r.found?.source, "x");
});

await test("another profile's picture, or one off X's image host, is not taken; the site's icon is", async () => {
  const w = web({
    "https://x.com/acme_pay": xPage("https://evil.example/profile_images/42/a.jpg"),
    "https://api.fxtwitter.com/acme_pay": { type: "application/json", body: JSON.stringify({ code: 200, user: { screen_name: "someone_else", avatar_url: PIC } }) },
    [PIC]: { type: "image/jpeg", body: jpeg(400, 400) },
    "https://acme.example/": { type: "text/html", body: '<html><head><link rel="apple-touch-icon" href="/apple.png"></head></html>' },
    "https://acme.example/apple.png": { type: "image/png", body: png(180, 180) },
  });
  const r = await F.findLogo({ x: "acme_pay", website: "https://acme.example" }, { get: w.get });
  assert.equal(r.found?.source, "site");
  assert.deepEqual(new Uint8Array(r.found!.bytes), png(180, 180));
  assert.equal(w.asked.includes(PIC), false);
  assert.equal(w.asked.includes("https://evil.example/profile_images/42/a.jpg"), false);
});

await test("a site with no page still gets its usual icon paths tried, an SVG or tiny icon is skipped", async () => {
  const w = web({
    "https://acme.example/": { status: 500, type: "text/html" },
    "https://acme.example/apple-touch-icon.png": { type: "image/png", body: png(8, 8) },
    "https://acme.example/favicon.ico": { type: "image/x-icon", body: ico(48, 48) },
  });
  const r = await F.findLogo({ x: null, website: "https://acme.example" }, { get: w.get });
  assert.equal(r.found?.source, "site");
  assert.deepEqual(r.tried, ["site_page:status_500", "site_icon:not_a_logo"]);
});

await test("nothing found logs short codes only, never a handle or an address", async () => {
  const w = web({ "https://x.com/acme_pay": signInWall });
  const r = await F.findLogo({ x: "acme_pay", website: "https://acme.example" }, { get: w.get });
  assert.equal(r.found, null);
  const log = r.tried.join(",");
  assert.ok(r.tried.length > 0);
  assert.equal(/acme|https?:|\//i.test(log), false, log);
  assert.equal((await F.findLogo({ x: null, website: null }, { get: w.get })).found, null);
});

await test("the whole search stops at its budget", async () => {
  const w = web({ "https://x.com/acme_pay": { hang: true }, "https://api.fxtwitter.com/acme_pay": { hang: true }, "https://acme.example/": { hang: true } });
  const started = Date.now();
  const r = await F.findLogo({ x: "acme_pay", website: "https://acme.example" }, { get: w.get, budgetMs: 150 });
  assert.equal(r.found, null);
  assert.ok(Date.now() - started < 3_000, `took ${Date.now() - started} ms`);
});

// ---------------------------------------------------------------- the portal

const me = wallet();
const meCookie = sessionOf(me);

await test("signing up keeps the X profile; a bad one is refused in words", async () => {
  const bad = await json(await accountPut(req("/api/partners/account", { method: "PUT", body: { name: "Harbor Test", x: "x.com/home" }, cookie: meCookie }) as never));
  assert.equal(bad.ok, false);
  assert.equal(bad.error?.code, "bad_x");
  const badSite = await json(await accountPut(req("/api/partners/account", { method: "PUT", body: { name: "Harbor Test", website: "https://192.168.1.1" }, cookie: meCookie }) as never));
  assert.equal(badSite.error?.code, "bad_website");
  const ok = await json(await accountPut(req("/api/partners/account", { method: "PUT", body: { name: "Harbor Test", x: "@harbor_test" }, cookie: meCookie }) as never));
  assert.equal(ok.ok, true, JSON.stringify(ok.error));
  const p = ok.data!.partner as { x: string; website: string | null; logo: unknown };
  assert.equal(p.x, "harbor_test");
  assert.equal(p.website, null);
  assert.equal(p.logo, null);
});

const mine = (await P.getPartnerByOwner(me))!;

await test("an upload becomes the logo, served to its own account only", async () => {
  const up = await json(await logoPost(req("/api/partners/logo", { method: "POST", body: { action: "upload", image: dataUrl(webp(256, 256), "image/webp") }, cookie: meCookie }) as never));
  assert.equal(up.ok, true, JSON.stringify(up.error));
  const logo = (up.data!.partner as { logo: { source: string; version: string; url: string } }).logo;
  assert.equal(logo.source, "upload");
  assert.equal(logo.url, `/api/partners/logo/${mine.id}?v=${logo.version}`);

  asNobody();
  const res = await logoOf(mine.id, meCookie, logo.version);
  assert.equal(res.status, 200);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), webp(256, 256));
  assert.equal(res.headers.get("content-type"), "image/webp");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.match(res.headers.get("cache-control")!, /immutable/);
  assert.equal((await logoOf(mine.id, meCookie)).headers.get("cache-control"), "private, no-cache", "no version: checked each time");

  assert.equal((await logoOf(mine.id)).status, 404, "signed out");
  assert.equal((await logoOf(mine.id, sessionOf(wallet()))).status, 404, "another wallet");
  assert.equal((await logoOf(acme.id, meCookie)).status, 404, "another account's logo");
  assert.equal((await logoOf("not-an-id", meCookie)).status, 404);
  asAdmin();
  assert.equal((await logoOf(mine.id)).status, 200, "an admin");
  asNobody();
});

await test("an upload that is not a kept image is refused", async () => {
  for (const image of [dataUrl(svg, "image/svg+xml"), dataUrl(svg, "image/png"), dataUrl(png(8, 8)), "hello"]) {
    const r = await json(await logoPost(req("/api/partners/logo", { method: "POST", body: { action: "upload", image }, cookie: meCookie }) as never));
    assert.equal(r.error?.code, "bad_image", image.slice(0, 30));
  }
  assert.equal((await P.getPartner(mine.id))!.logo?.source, "upload", "the logo before it stays");
});

await test("a logo change needs the Gloam site, a session and an account", async () => {
  const other = await json(await logoPost(req("/api/partners/logo", { method: "POST", body: { action: "remove" }, cookie: meCookie, origin: "https://evil.example" }) as never));
  assert.equal(other.error?.code, "bad_origin");
  const nobody = await logoPost(req("/api/partners/logo", { method: "POST", body: { action: "remove" } }) as never);
  assert.equal(nobody.status, 401);
  const noAccount = await json(await logoPost(req("/api/partners/logo", { method: "POST", body: { action: "remove" }, cookie: sessionOf(wallet()) }) as never));
  assert.equal(noAccount.error?.code, "no_account");
  const bad = await json(await logoPost(req("/api/partners/logo", { method: "POST", body: { action: "steal" }, cookie: meCookie }) as never));
  assert.equal(bad.error?.code, "bad_request");
  assert.equal((await P.getPartner(mine.id))!.logo?.source, "upload");
});

await test("a search after a save keeps an uploaded logo; a search with no site or X is refused", async () => {
  const kept = await json(await logoPost(req("/api/partners/logo", { method: "POST", body: { action: "fetch", keepUpload: true }, cookie: meCookie }) as never));
  assert.equal(kept.data?.kept, "upload");
  assert.equal(kept.data?.found, false);
  const bare = wallet();
  await P.upsertPartner(bare, { name: "Bare Test" });
  const none = await json(await logoPost(req("/api/partners/logo", { method: "POST", body: { action: "fetch" }, cookie: sessionOf(bare) }) as never));
  assert.equal(none.error?.code, "no_profile");
});

await test("logo searches are limited per wallet per hour", async () => {
  const busy = wallet();
  await P.upsertPartner(busy, { name: "Busy Test", x: "busy_test" });
  for (let i = 0; i < 12; i++) await hitRateLimit(`wallet:${busy.toLowerCase()}`, "partner-logo-fetch", 12, Date.now(), 3600);
  const r = await logoPost(req("/api/partners/logo", { method: "POST", body: { action: "fetch" }, cookie: sessionOf(busy) }) as never);
  assert.equal(r.status, 429);
});

await test("removing the logo goes back to initials", async () => {
  const r = await json(await logoPost(req("/api/partners/logo", { method: "POST", body: { action: "remove" }, cookie: meCookie }) as never));
  assert.equal((r.data!.partner as { logo: unknown }).logo, null);
  assert.equal((await logoOf(mine.id, meCookie)).status, 404);
});

// ---------------------------------------------------------------- admin

const RH_TEST = getNetwork("robinhood");
const USDG = "0x7E955252E15c84f5768B83c41a71F9eba181802F" as Address;

await test("an admin can hide a test account: it leaves the program's totals and keeps working", async () => {
  const real = await P.upsertPartner(wallet(), { name: "Real Test" });
  const probe = await P.upsertPartner(wallet(), { name: "Probe Test" });
  await P.recordActivity({ partner: real, keyId: "k1", network: RH_TEST, kind: "deposit", txHash: `0x${"a1".repeat(32)}` as Hex, edge: { asset: USDG, amount: 1_000_000n } });
  await P.recordActivity({ partner: probe, keyId: "k2", network: RH_TEST, kind: "deposit", txHash: `0x${"b2".repeat(32)}` as Hex, edge: { asset: USDG, amount: 1_000_000n } });
  const list = async () => (await json(await adminGet(req("/api/partners/admin?tier=testnet") as never))).data as {
    partners: { id: string; hidden: boolean; totals: { deposits: number } | null }[];
    totals: { deposits: number };
  };

  asNobody();
  const refused = await adminPost(req("/api/partners/admin", { method: "POST", body: { id: probe.id, hidden: true } }) as never);
  assert.equal(refused.status, 401);

  asAdmin();
  const before = await list();
  const all = before.totals.deposits;
  const hid = await json(await adminPost(req("/api/partners/admin", { method: "POST", body: { id: probe.id, hidden: true } }) as never));
  assert.equal((hid.data!.partner as { hidden: boolean }).hidden, true);
  const after = await list();
  assert.equal(after.totals.deposits, all - 1, "the program leaves it out");
  const row = after.partners.find((x) => x.id === probe.id)!;
  assert.equal(row.hidden, true);
  assert.equal(row.totals?.deposits, 1, "its own figures stay");
  assert.ok(await P.getPartner(probe.id), "the account is still there");

  await adminPost(req("/api/partners/admin", { method: "POST", body: { id: probe.id, hidden: false } }) as never);
  assert.equal((await list()).totals.deposits, all, "shown again, counted again");
  asNobody();
});

await test("an admin's logo search keeps an upload and needs a site or X", async () => {
  asAdmin();
  await LG.setLogo(acme.id, png(64, 64), "upload");
  const kept = await json(await adminPost(req("/api/partners/admin", { method: "POST", body: { id: acme.id, refreshLogo: true } }) as never));
  assert.equal(kept.data?.kept, "upload");
  const bare = await P.upsertPartner(wallet(), { name: "Nothing Test" });
  const none = await json(await adminPost(req("/api/partners/admin", { method: "POST", body: { id: bare.id, refreshLogo: true } }) as never));
  assert.equal(none.error?.code, "no_profile");
  asNobody();
});

await test("removing an account drops its logo and hidden mark", async () => {
  await P.setHidden(acme.id, true);
  assert.ok(await LG.readLogo(acme.id));
  const removed = await removePartner(acme.id);
  assert.ok(removed);
  assert.equal(await LG.readLogo(acme.id), null);
  assert.equal(await kv1(["GET", k("logo-meta", acme.id)]), null);
  assert.equal(await kv1(["GET", k("hidden", acme.id)]), null);
});

console.log(`\n${passed} passed`);
