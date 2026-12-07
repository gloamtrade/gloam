import "server-only";

/**
 * The Gloam quest on Starknet Quest, server side: the routes under
 * /api/starknet/quest (lib/starknetPrivacy/quest says what each step means).
 *
 *  - The link: the Starknet Quest wallet and the Gloam private account, in the
 *    app's store (lib/partnersKv: Upstash Redis in production), both ways:
 *    snquest:w:<wallet> holds the account and snquest:a:<account> the wallet.
 *    The first link wins on both sides. A link lapses after LINK_TTL_S.
 *  - The check: the pool's own events for the linked account, read over RPC
 *    from STARKNET_QUEST_FROM_BLOCK, each kept only when Gloam's relay sent its
 *    transaction. A pass is kept for 7 days (snquest:ok:<step>:<wallet>); a
 *    miss for 30 seconds, in this instance's memory only.
 * The answer is one bit per wallet and step: never the account, never an amount.
 *
 * Environment (names only):
 *  - STARKNET_QUEST_ENABLED: "1" turns both routes on (404 otherwise).
 *  - STARKNET_QUEST_MIN_USDC: whole USDC an account must have added (default 20).
 *  - STARKNET_QUEST_FROM_BLOCK: the first block read (default QUEST_FROM_BLOCK).
 *  - STARKNET_QUEST_RELAYS: older relay addresses whose transactions count too,
 *    comma separated (the current one is GLOAM_STARKNET_RELAYER_ADDRESS).
 */
import { kv, kv1 } from "@/lib/partnersKv";
import { clientIp, hitBatchedCount, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import type { StarknetNetwork, StarknetNetworkConfig, StarknetToken } from "./config";
import { questAddress, questEligibility, questEventKeys, questRelays, type QuestEvent, type QuestStep } from "./quest";
import { relayKeys, serverConfig, starknetUpstream, wholeToBase } from "./server";

type Env = Record<string, string | undefined>;

export function questEnabled(env: Env = process.env): boolean {
  return (env.STARKNET_QUEST_ENABLED ?? "").trim() === "1";
}

/**
 * The first block the check reads, unless STARKNET_QUEST_FROM_BLOCK says. On
 * mainnet the first block of 25 November 2026 (UTC), read 2026-11-29: before
 * Gloam's relay (its account deployed at 18,596,782, 27 November 01:17 UTC)
 * sent anything. Not the pool's deploy block (8,978,970): one account's events
 * from there took the public node about 16 seconds to read, from here under one.
 */
export const QUEST_FROM_BLOCK: Record<StarknetNetwork, number> = { mainnet: 18_491_031, sepolia: 0, devnet: 0 };

/** Whole USDC the deposit step asks for by default. */
export const QUEST_MIN_USDC_DEFAULT = 20n;

/** A pass is kept this long; a miss this long, in memory. */
export const QUEST_OK_TTL_S = 7 * 86_400;
export const QUEST_MISS_MS = 30_000;
/** A link lapses after this long (the quest is long over by then). */
export const LINK_TTL_S = 180 * 86_400;

/** How long one check may read the node, the event pages it may read per filter, and the transactions it looks up. */
export const QUEST_DEADLINE_MS = 8_000;
export const QUEST_MAX_PAGES = 40;
export const QUEST_MAX_EVENTS = 200;
const TX_BATCH = 50;

/** Per IP a minute (Starknet Quest asks from its own servers, for everyone), and node reads for everyone a minute. */
export const QUEST_LIMITS = {
  checkPerIpPerMin: 1_200,
  scansPerMin: 600,
  linkPerIpPerMin: 10,
  linkPerIpPerDay: 60,
} as const;

export type QuestSettings = {
  cfg: StarknetNetworkConfig;
  upstream: string;
  pool: string;
  token: StarknetToken;
  relays: string[];
  /** Base units the deposit step asks for. */
  min: bigint;
  fromBlock: number;
};

function blockFrom(v: string | undefined): number | null {
  const t = (v ?? "").trim();
  return /^\d{1,12}$/.test(t) ? Number(t) : null;
}

/** What the check reads with, or null when this deployment has no pool or no USDC. */
export function questSettings(env: Env = process.env): QuestSettings | null {
  const cfg = serverConfig(env);
  if (!cfg.pool) return null;
  const token = cfg.tokens.find((t) => t.symbol === "USDC") ?? cfg.tokens[0];
  if (!token) return null;
  const set = wholeToBase(env.STARKNET_QUEST_MIN_USDC, token.decimals);
  const min = set !== null && set > 0n ? set : QUEST_MIN_USDC_DEFAULT * 10n ** BigInt(token.decimals);
  return {
    cfg,
    upstream: starknetUpstream(cfg, env),
    pool: cfg.pool,
    token,
    relays: questRelays(relayKeys(env)?.address, env.STARKNET_QUEST_RELAYS),
    min,
    fromBlock: blockFrom(env.STARKNET_QUEST_FROM_BLOCK) ?? QUEST_FROM_BLOCK[cfg.network],
  };
}

// ------------------------------------------------------------------ limits

export async function questCheckRate(req: Request, now = Date.now()) {
  return hitBatchedCount(clientIp(req), "sn-quest", 1, QUEST_LIMITS.checkPerIpPerMin, { slack: 15, syncMs: 60_000 }, now);
}

async function questScanRate(now = Date.now()) {
  return hitBatchedCount("all", "sn-quest-scan-all", 1, QUEST_LIMITS.scansPerMin, { slack: 20, syncMs: 10_000 }, now);
}

/** One more link try from this IP: false once its minute or its day is used. */
export async function questLinkRate(req: Request, now = Date.now()): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const ip = clientIp(req);
  const minute = await hitRateLimit(ip, "sn-quest-link", QUEST_LIMITS.linkPerIpPerMin, now);
  if (!minute.allowed) return minute;
  return hitRateLimit(ip, "sn-quest-link-day", QUEST_LIMITS.linkPerIpPerDay, now, 86_400);
}

// ------------------------------------------------------------------ the link

const qk = (...parts: string[]) => `gloam:starknet:v1:snquest:${parts.join(":")}`;

export type QuestLinkStored = { ok: true } | { ok: false; taken: "wallet" } | { ok: false; taken: "account"; linked: string };

/**
 * Link `wallet` and `account` (both in questAddress form), first link wins:
 * the same pair again is fine; a wallet linked to another account, or an
 * account linked to another wallet, is refused. Each side is set only if
 * empty (SET NX), so two links racing can't both win; a side left alone by a
 * link cut short is filled in by the same link again.
 */
export async function storeQuestLink(wallet: string, account: string): Promise<QuestLinkStored> {
  const wk = qk("w", wallet);
  const ak = qk("a", account);
  const [w0, a0] = (await kv([
    ["GET", wk],
    ["GET", ak],
  ])) as [unknown, unknown];
  if (typeof w0 === "string" && w0 !== account) return { ok: false, taken: "wallet" };
  if (typeof a0 === "string" && a0 !== wallet) return { ok: false, taken: "account", linked: a0 };
  let setAccount = false;
  if (a0 !== wallet) {
    if ((await kv1(["SET", ak, wallet, "NX", "EX", LINK_TTL_S])) === "OK") setAccount = true;
    else {
      const now = await kv1(["GET", ak]);
      if (now !== wallet) return { ok: false, taken: "account", linked: String(now) };
    }
  }
  if (w0 !== account && (await kv1(["SET", wk, account, "NX", "EX", LINK_TTL_S])) !== "OK") {
    if ((await kv1(["GET", wk])) !== account) {
      // Another account took the wallet first: give this account's side back.
      if (setAccount && (await kv1(["GET", ak])) === wallet) await kv1(["DEL", ak]);
      return { ok: false, taken: "wallet" };
    }
  }
  return { ok: true };
}

/** The account linked to `wallet`, or null. */
export async function linkedAccount(wallet: string): Promise<string | null> {
  const v = await kv1(["GET", qk("w", wallet)]);
  return typeof v === "string" ? questAddress(v) : null;
}

// ------------------------------------------------------------------ reading the pool

type RawEvent = { keys?: string[]; data?: string[]; transaction_hash?: string; from_address?: string };

async function rpc(upstream: string, body: unknown, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal, cache: "no-store" });
  if (!res.ok) throw new Error(`node answered ${res.status}`);
  return res.json();
}

/** One page of the pool's events matching `keys`. */
async function eventPage(s: QuestSettings, keys: string[][], token: string | undefined, signal: AbortSignal): Promise<{ events: RawEvent[]; next?: string }> {
  const j = (await rpc(
    s.upstream,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "starknet_getEvents",
      params: { filter: { address: s.pool, from_block: { block_number: s.fromBlock }, to_block: "latest", keys, chunk_size: 1000, ...(token ? { continuation_token: token } : {}) } },
    },
    signal
  )) as { result?: { events?: RawEvent[]; continuation_token?: string }; error?: { message?: string } };
  if (!j.result || !Array.isArray(j.result.events)) throw new Error(`getEvents: ${j.error?.message ?? "no result"}`);
  return { events: j.result.events, next: j.result.continuation_token || undefined };
}

/** Who sent each transaction (an invoke's sender_address), in batches; null when the node has none. */
async function senders(s: QuestSettings, hashes: string[], signal: AbortSignal): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const todo = [...new Set(hashes)];
  for (let i = 0; i < todo.length; i += TX_BATCH) {
    const batch = todo.slice(i, i + TX_BATCH);
    const j = await rpc(
      s.upstream,
      batch.map((h, n) => ({ jsonrpc: "2.0", id: n, method: "starknet_getTransactionByHash", params: [h] })),
      signal
    );
    if (!Array.isArray(j)) throw new Error("getTransactionByHash: no batch answer");
    const byId = new Map((j as { id?: unknown; result?: { sender_address?: unknown } }[]).map((r) => [r?.id, r]));
    batch.forEach((h, n) => {
      const sender = byId.get(n)?.result?.sender_address;
      out.set(h, typeof sender === "string" ? sender : null);
    });
  }
  return out;
}

/**
 * Whether `account` passes `step`: the pool's events for it, page by page,
 * with the sender of each event's transaction, until it passes or the events
 * run out (or the page and event caps are reached).
 */
export async function scanQuestStep(account: string, step: QuestStep, s: QuestSettings, signal: AbortSignal): Promise<boolean> {
  const keys = questEventKeys(account, s.token.address)[step];
  const seen: QuestEvent[] = [];
  let token: string | undefined;
  for (let page = 0; page < QUEST_MAX_PAGES; page++) {
    const r = await eventPage(s, keys, token, signal);
    const mine = r.events.filter((e) => questAddress(e.from_address ?? s.pool) === questAddress(s.pool) && typeof e.transaction_hash === "string");
    if (mine.length) {
      const from = await senders(s, mine.map((e) => e.transaction_hash!), signal);
      for (const e of mine) seen.push({ keys: e.keys ?? [], data: e.data ?? [], sender: from.get(e.transaction_hash!) ?? null });
      const at = questEligibility({
        account,
        token: s.token.address,
        relays: s.relays,
        viewingKeySets: step === "open" ? seen : [],
        deposits: step === "deposit" ? seen : [],
        min: s.min,
      });
      if (at.eligible[step]) return true;
    }
    token = r.next;
    if (!token || seen.length >= QUEST_MAX_EVENTS) break;
  }
  return false;
}

// ------------------------------------------------------------------ the check

export type QuestBody = { eligible: true } | { eligible: false; step: "link" | QuestStep; error?: string };
export type QuestAnswer = { status: number; body: QuestBody };

const misses = new Map<string, { at: number; body: QuestBody }>();
const inflight = new Map<string, Promise<QuestAnswer>>();
const MISSES_MAX = 10_000;

/** Forget the misses this instance holds (self-tests). */
export function resetQuestMisses(): void {
  misses.clear();
}

/**
 * The answer Starknet Quest reads for `wallet` (questAddress form) and `step`:
 * {"eligible":true}, or {"eligible":false,"step":...} naming what is missing
 * (the link, the open or the deposit).
 */
export async function questAnswer(wallet: string, step: QuestStep, s: QuestSettings, now = Date.now()): Promise<QuestAnswer> {
  const id = `${step}:${wallet}`;
  const miss = misses.get(id);
  if (miss && now - miss.at < QUEST_MISS_MS) return { status: 200, body: miss.body };
  let ok: unknown;
  let linked: unknown;
  try {
    [ok, linked] = await kv([
      ["GET", qk("ok", step, wallet)],
      ["GET", qk("w", wallet)],
    ]);
  } catch {
    return { status: 503, body: { eligible: false, step, error: "unavailable" } };
  }
  if (ok === "1") return { status: 200, body: { eligible: true } };
  const account = typeof linked === "string" ? questAddress(linked) : null;
  if (!account) return { status: 200, body: { eligible: false, step: "link" } };

  const running = inflight.get(id);
  if (running) return running;
  const work = (async (): Promise<QuestAnswer> => {
    const rate = await questScanRate(now);
    if (!rate.allowed) return { status: 429, body: { eligible: false, step, error: "busy" } };
    let pass: boolean;
    try {
      pass = await scanQuestStep(account, step, s, AbortSignal.timeout(QUEST_DEADLINE_MS));
    } catch {
      return { status: 503, body: { eligible: false, step, error: "unavailable" } };
    }
    if (pass) {
      await kv1(["SET", qk("ok", step, wallet), "1", "EX", QUEST_OK_TTL_S]).catch(() => {});
      return { status: 200, body: { eligible: true } };
    }
    if (misses.size >= MISSES_MAX) misses.clear();
    const body: QuestBody = { eligible: false, step };
    misses.set(id, { at: now, body });
    return { status: 200, body };
  })().finally(() => inflight.delete(id));
  inflight.set(id, work);
  return work;
}
