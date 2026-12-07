import "server-only";

/**
 * Gloam on Starknet for /admin, read from Starknet itself. Server only; on
 * only while NEXT_PUBLIC_STARKNET_ENABLED is on, on mainnet (metrics
 * STARKNET_ADMIN_ON). lib/onchainMetrics reads it beside the EVM vaults and
 * Solana, and keeps it in the same one-minute snapshot.
 *
 * Gloam's relay sends every pool transaction and pays the gas of each in
 * STRK, so its STRK Transfers (starknet_getEvents on STRK, keyed by the relay
 * as sender) list every transaction it sent, from its first. Each one is
 * fetched once (its receipt and its block's time) and read by metricsParse; a
 * transaction never changes, so what it was read as is kept in Redis by hash,
 * and the next read only lists blocks from the last one it finished at. The
 * first read, or a long gap, is caught up over several reads. Nothing on the
 * money path changes: this only reads what the chain already shows.
 */
import { jsonOf, kv } from "@/lib/partnersKv";
import { STARKNET_STRK, starknetConfig } from "./config";
import { relayKeys, starknetUpstream } from "./server";
import { mainnetParseContext, parseRelayReceipt, snHex, SN_SELECTORS, type ParseContext, type RpcReceipt } from "./metricsParse";
import { STARKNET_ADMIN_ON, starknetFigures, type SnEvent, type StarknetMetrics } from "./metrics";

/**
 * Gloam's Starknet relay on mainnet since Starknet opened (public: it sends
 * and pays for every pool transaction). The relay the server signs with now is
 * read too, so a new relay key adds to the history instead of replacing it.
 */
export const MAINNET_RELAYS: readonly string[] = ["0x4599d3c3b2563458752733b983e57d3df55decfbc66f33d432ca8f5db3ae4ec"];

/** The relay's first transaction, its own deploy (2026-11-27): nothing Gloam did on Starknet is older. */
export const MAINNET_FROM_BLOCK = 18_596_782;

export function starknetRelays(env: Record<string, string | undefined> = process.env): string[] {
  const now = relayKeys(env)?.address;
  return [...new Set([...(now ? [now] : []), ...MAINNET_RELAYS].map((a) => snHex(a)))];
}

export type SnRpc = <T>(method: string, params: unknown) => Promise<T>;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** JSON-RPC to `url`: 15s a call, one retry after a 429 or a 5xx. Errors never carry the URL. */
export function makeSnRpc(url: string, fetchImpl: typeof fetch = fetch): SnRpc {
  return async <T>(method: string, params: unknown): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(15_000),
          cache: "no-store",
        });
      } catch {
        if (attempt < 1) {
          await sleep(800);
          continue;
        }
        throw new Error(`${method}: no answer`);
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 1) {
        await sleep(1_200);
        continue;
      }
      if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
      const j = (await res.json()) as { result?: T; error?: { code?: number } };
      if (j.error) throw new Error(`${method}: error ${j.error.code ?? ""}`.trim());
      return j.result as T;
    }
  };
}

/* ------------------------------------------------------------------ relay */

const CHUNK = 1_000;
/** Event pages per read; a longer history is caught up on the next reads. */
const MAX_PAGES = 5;
/** New transactions fetched per read, a few at a time; the rest wait for the next read. */
const MAX_FETCH = 40;
const FETCH_AT_ONCE = 4;

type EventsPage = { events?: { transaction_hash?: string; block_number?: number }[]; continuation_token?: string };

/**
 * What one relay has been read to. `from`: every block before it has been
 * listed. `token`: a listing from `from` that stopped early, to go on from.
 * `pending`: listed transactions still to be fetched, with their blocks.
 */
type RelayState = { txs: Map<string, SnEvent>; from: number; token: string | null; pending: { tx: string; block: number }[] };
type Cursor = { from?: number; token?: string | null; pending?: { tx?: string; block?: number }[] };

const relayStates = new Map<string, RelayState>();
const blockTimes = new Map<number, number>();
const txKey = (relay: string) => `gloam:starknet:relay:v1:${relay}:tx`;
const cursorKey = (relay: string) => `gloam:starknet:relay:v1:${relay}:cursor`;
const isHash = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-f]{1,64}$/.test(v);
const isBlock = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** What a relay has been read to: this instance's memory, else Redis, else nothing (read from the start). */
async function loadRelay(relay: string, fromBlock: number): Promise<RelayState> {
  const hit = relayStates.get(relay);
  if (hit) return hit;
  const s: RelayState = { txs: new Map(), from: fromBlock, token: null, pending: [] };
  try {
    const [h, c] = await kv([
      ["HGETALL", txKey(relay)],
      ["GET", cursorKey(relay)],
    ]);
    const flat = Array.isArray(h) ? h : [];
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const e = jsonOf<SnEvent>(flat[i + 1]);
      if (e && e.tx === String(flat[i]) && typeof e.k === "string") s.txs.set(e.tx, e);
    }
    const cur = jsonOf<Cursor>(c);
    if (cur) {
      if (isBlock(cur.from) && cur.from >= fromBlock) s.from = cur.from;
      s.token = typeof cur.token === "string" && cur.token.length < 512 ? cur.token : null;
      s.pending = (cur.pending ?? []).filter((p): p is { tx: string; block: number } => isHash(p.tx) && isBlock(p.block));
    }
  } catch {
    /* no store: this instance reads from the start and keeps what it read */
  }
  relayStates.set(relay, s);
  return s;
}

/** The relay's STRK Transfers from `from`, a page at a time. */
function eventsPage(rpc: SnRpc, relay: string, from: number, token: string | null): Promise<EventsPage> {
  return rpc<EventsPage>("starknet_getEvents", {
    filter: {
      from_block: { block_number: from },
      to_block: "latest",
      address: STARKNET_STRK,
      keys: [[snHex(SN_SELECTORS.transfer)], [relay]],
      chunk_size: CHUNK,
      ...(token ? { continuation_token: token } : {}),
    },
  });
}

/** A block's time, unix seconds; asked once per block. */
async function blockTime(rpc: SnRpc, block: number): Promise<number> {
  const hit = blockTimes.get(block);
  if (hit != null) return hit;
  const b = await rpc<{ timestamp?: number }>("starknet_getBlockWithTxHashes", { block_id: { block_number: block } });
  const ts = typeof b?.timestamp === "number" ? b.timestamp : 0;
  if (ts) blockTimes.set(block, ts);
  return ts;
}

/** Reads what the relay sent since the last read into its state, and keeps it. */
export async function scanRelay(rpc: SnRpc, relay: string, ctx: ParseContext, fromBlock = MAINNET_FROM_BLOCK): Promise<RelayState> {
  const s = await loadRelay(relay, fromBlock);
  const listed = new Map<string, number>();
  let token = s.token;
  let complete = false;
  let top = s.from;
  for (let page = 0; page < MAX_PAGES; page++) {
    let got: EventsPage;
    try {
      got = await eventsPage(rpc, relay, s.from, token);
    } catch (e) {
      // A kept page token the node no longer knows: list again from the block instead.
      if (!token || page > 0) throw e;
      token = null;
      got = await eventsPage(rpc, relay, s.from, null);
    }
    for (const ev of got?.events ?? []) {
      if (!isHash(ev.transaction_hash?.toLowerCase()) || !isBlock(ev.block_number)) continue;
      const h = snHex(ev.transaction_hash!);
      if (!listed.has(h)) listed.set(h, ev.block_number);
      top = Math.max(top, ev.block_number);
    }
    token = got?.continuation_token ?? null;
    if (!token) {
      complete = true;
      break;
    }
  }

  const want: { tx: string; block: number }[] = [];
  for (const [tx, block] of listed) if (!s.txs.has(tx)) want.push({ tx, block });
  for (const p of s.pending) if (!s.txs.has(p.tx) && !want.some((w) => w.tx === p.tx)) want.push(p);
  const now = want.slice(0, MAX_FETCH);
  const fresh: SnEvent[] = [];
  const missed: { tx: string; block: number }[] = [];
  for (let i = 0; i < now.length; i += FETCH_AT_ONCE) {
    const batch = now.slice(i, i + FETCH_AT_ONCE);
    const got = await Promise.all(
      batch.map(async (p) => {
        try {
          const r = await rpc<RpcReceipt | null>("starknet_getTransactionReceipt", { transaction_hash: p.tx });
          if (!r || !r.execution_status) return null;
          const block = isBlock(r.block_number) ? r.block_number : p.block;
          return parseRelayReceipt(p.tx, r, { ts: await blockTime(rpc, block), block }, ctx);
        } catch {
          return null;
        }
      })
    );
    batch.forEach((p, j) => {
      const e = got[j];
      // Kept only with its time: one without waits, so the day rows never miss it.
      if (e && e.ts) fresh.push(e);
      else missed.push(p);
    });
  }

  for (const e of fresh) s.txs.set(e.tx, e);
  s.pending = [...missed, ...want.slice(MAX_FETCH)];
  if (complete) {
    // The newest block listed may still gain transactions: the next read starts at it again.
    s.from = top;
    s.token = null;
  } else s.token = token;

  const cmds: (string | number)[][] = [];
  if (fresh.length) cmds.push(["HSET", txKey(relay), ...fresh.flatMap((e) => [e.tx, JSON.stringify(e)])]);
  cmds.push(["SET", cursorKey(relay), JSON.stringify({ from: s.from, token: s.token, pending: s.pending } satisfies Cursor)]);
  await kv(cmds).catch(() => {
    /* kept in memory; the next read writes it again */
  });
  return s;
}

/* ------------------------------------------------------------------ read */

/** The most a read waits on Starknet before showing what it already has. */
const READ_BUDGET_MS = 25_000;

/**
 * Starknet's figures for /admin, lined up with the EVM side's days; null
 * while Starknet is off or not on mainnet. Never throws: a failed or slow read
 * shows the last figures read, with the error.
 */
export async function readStarknetMetrics(days: string[], revenueDays: string[], launchDays: string[]): Promise<StarknetMetrics | null> {
  if (!STARKNET_ADMIN_ON) return null;
  const started = Date.now();
  const relays = starknetRelays();
  const cfg = starknetConfig("mainnet");
  const ctx = mainnetParseContext(relays);
  const rpc = makeSnRpc(starknetUpstream(cfg));
  let error: string | null = null;
  const scans = Promise.all(
    relays.map((r) =>
      scanRelay(rpc, r, ctx).catch((e: unknown) => {
        console.warn("gloam_starknet_metrics", r.slice(0, 8), e instanceof Error ? e.message.slice(0, 80) : "failed");
        error = "Could not read Starknet. The details are in the server logs.";
      })
    )
  );
  const done = await Promise.race([scans.then(() => true), sleep(READ_BUDGET_MS).then(() => false)]);
  if (!done) error = "Starknet is slow to answer: these are the figures read so far.";

  const events: SnEvent[] = [];
  for (const r of relays) {
    const s = relayStates.get(r) ?? (await loadRelay(r, MAINNET_FROM_BLOCK));
    events.push(...s.txs.values());
  }
  const blocks = events.filter((e) => e.k !== "failed").map((e) => e.block);
  return starknetFigures({
    relays,
    pool: cfg.pool ?? "",
    events,
    days,
    revenueDays,
    launchDays,
    lastBlock: blocks.length ? Math.max(...blocks) : null,
    readMs: Date.now() - started,
    error,
  });
}

/** For self-tests: forget what this instance has read. */
export function resetStarknetMetrics(): void {
  relayStates.clear();
  blockTimes.clear();
}
