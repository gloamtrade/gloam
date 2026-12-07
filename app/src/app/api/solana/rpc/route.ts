import { NextResponse } from "next/server";
import { readCappedBody } from "@/lib/cspReport";
import { SOLANA_RINGS_ENABLED, SOLANA_RINGS_NETWORK } from "@/lib/solanaRings/config";
import { RINGS_RPC_MAX_BATCH, RINGS_RPC_MAX_BODY, ringsRpcCallAllowed } from "@/lib/solanaRings/proxyPolicy";
import { heliusRpcUrl, rebroadcastRpcUrl, ringsProxyRate } from "@/lib/solanaRings/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const NO_STORE = { "Cache-Control": "no-store" };

type Call = { jsonrpc?: string; id?: unknown; method?: unknown; params?: unknown };
type Reply = { jsonrpc: "2.0"; id: unknown; result?: unknown; error?: { code: number; message: string } };

const fail = (id: unknown, code: number, message: string): Reply => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/**
 * A repeat send: sendTransaction with skipPreflight, which Gloam's pages and
 * the SDK use only to send again a transaction they already sent (their first
 * sends keep the preflight). These go to a public Solana RPC, never Helius, so
 * they don't use up Helius's sendTransaction allowance.
 */
function isRebroadcast(c: Call): boolean {
  if (c.method !== "sendTransaction" || !Array.isArray(c.params)) return false;
  const opts = c.params[1] as { skipPreflight?: unknown } | undefined;
  return opts?.skipPreflight === true;
}

let lastPublicNote = 0;

/** Repeat sends through the public RPC. A failure answers -32005 (nothing taken), as a repeat that doesn't go through costs nothing. */
async function sendAgainPublicly(calls: Call[]): Promise<Reply[]> {
  const busy = () => calls.map((c) => fail(c.id, -32005, "Couldn't send it again right now."));
  try {
    const res = await fetch(rebroadcastRpcUrl(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(calls.map((c) => ({ jsonrpc: "2.0", id: c.id ?? null, method: c.method, params: c.params ?? [] }))),
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!res.ok) throw Object.assign(new Error("status"), { status: res.status });
    const json = (await res.json()) as unknown;
    return Array.isArray(json) ? (json as Reply[]) : [json as Reply];
  } catch (e) {
    // a repeat every 2 seconds per pending send: said at most once a minute per instance
    if (Date.now() - lastPublicNote > 60_000) {
      lastPublicNote = Date.now();
      console.warn("solana_rebroadcast_public", JSON.stringify({ status: (e as { status?: number }).status ?? null, calls: calls.length }));
    }
    return busy();
  }
}

/**
 * Gloam's Solana RPC for Privacy Rings: the browser and the SDK call this, and
 * it calls Helius with the key, which stays on the server. Same-origin pages
 * only, the methods in lib/solanaRings/proxyPolicy, rate limited per IP.
 */
export async function POST(req: Request) {
  if (!SOLANA_RINGS_ENABLED) return NextResponse.json({ error: "off" }, { status: 404, headers: NO_STORE });
  const upstream = heliusRpcUrl();
  if (!upstream) return NextResponse.json({ error: "not_configured" }, { status: 503, headers: NO_STORE });
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return NextResponse.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });
  if (!/^application\/json\s*(;|$)/i.test(req.headers.get("content-type") ?? "")) {
    return NextResponse.json({ error: "unsupported_media_type" }, { status: 415, headers: NO_STORE });
  }

  let text: string | null;
  try {
    text = await readCappedBody(req, RINGS_RPC_MAX_BODY);
  } catch {
    return NextResponse.json(fail(null, -32700, "Parse error"), { status: 400, headers: NO_STORE });
  }
  if (text === null) return NextResponse.json(fail(null, -32600, "Request too large"), { status: 413, headers: NO_STORE });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json(fail(null, -32700, "Parse error"), { status: 400, headers: NO_STORE });
  }
  const batch = Array.isArray(body);
  const items = (batch ? body : [body]) as Call[];
  if (items.length === 0 || items.length > RINGS_RPC_MAX_BATCH) {
    return NextResponse.json(fail(null, -32600, "Invalid request"), { status: 400, headers: NO_STORE });
  }

  const rate = await ringsProxyRate(req, items.length);
  if (!rate.allowed) {
    const replies = items.map((c) => fail(c?.id, -32005, "Too many requests, rate limited"));
    return NextResponse.json(batch ? replies : replies[0], { status: 429, headers: { ...NO_STORE, "Retry-After": String(rate.retryAfterSec) } });
  }

  const allowed = items.filter((c) => c && typeof c === "object" && ringsRpcCallAllowed(c, SOLANA_RINGS_NETWORK));
  const again = allowed.filter(isRebroadcast);
  const toHelius = allowed.filter((c) => !isRebroadcast(c));
  const publicReplies = again.length ? sendAgainPublicly(again) : Promise.resolve([] as Reply[]);
  let answered: Reply[] = [];
  if (toHelius.length) {
    const started = Date.now();
    // why Helius didn't answer, said once per failure: never the URL (it carries the key) or any params
    const note = (why: string, status: number | null) =>
      console.warn(
        "solana_rpc_upstream",
        JSON.stringify({ why, status, ms: Date.now() - started, calls: toHelius.length, methods: [...new Set(toHelius.map((c) => String(c.method)))].slice(0, 6) })
      );
    const unavailable = () => {
      const replies = items.map((c) => fail(c?.id, -32603, "Upstream RPC unavailable"));
      return NextResponse.json(batch ? replies : replies[0], { status: 502, headers: NO_STORE });
    };
    let res: Response;
    try {
      res = await fetch(upstream, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(toHelius.map((c) => ({ jsonrpc: "2.0", id: c.id ?? null, method: c.method, params: c.params ?? [] }))),
        signal: AbortSignal.timeout(20_000),
        cache: "no-store",
      });
    } catch (e) {
      note(e instanceof Error && e.name === "TimeoutError" ? "timeout" : "unreachable", null);
      return unavailable();
    }
    if (res.status === 429) {
      // Helius is limiting this burst: nothing was taken, so say so (the SDK reads -32005 as not sent) instead of a 502
      note("rate_limited", 429);
      const replies = items.map((c) => fail(c?.id, -32005, "Solana's RPC is busy right now. Try again in a moment."));
      const after = Number(res.headers.get("retry-after"));
      return NextResponse.json(batch ? replies : replies[0], {
        status: 429,
        headers: { ...NO_STORE, "Retry-After": String(Number.isFinite(after) && after > 0 ? Math.min(Math.ceil(after), 60) : 2) },
      });
    }
    try {
      const json = (await res.json()) as unknown;
      answered = Array.isArray(json) ? (json as Reply[]) : [json as Reply];
    } catch {
      note("bad_reply", res.status);
      return unavailable();
    }
  }
  answered = [...answered, ...(await publicReplies)];
  const byId = new Map(answered.map((r) => [JSON.stringify(r.id), r]));
  const replies = items.map((c) =>
    allowed.includes(c)
      ? (byId.get(JSON.stringify(c.id ?? null)) ?? fail(c.id, -32603, "No answer"))
      : fail(c?.id, -32601, "Method not allowed")
  );
  return NextResponse.json(batch ? replies : replies[0], { headers: NO_STORE });
}

export function GET() {
  return NextResponse.json({ error: "method_not_allowed" }, { status: 405, headers: { Allow: "POST", ...NO_STORE } });
}
