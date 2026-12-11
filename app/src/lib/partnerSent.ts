/**
 * What the Gloam relay sent with a partner's API keys, one row per transaction, for
 * the partner's own Transactions CSV (GET /api/partners/export?type=relay): what a
 * partner merges into its own month-end report, matched by transaction hash. Server only.
 *
 * A row is written when the relay sends (lib/partnerRelay): when, the network, the
 * vault it went to (a network's post-quantum vault, or the old one a move left
 * behind), what it was, its hash, the key that sent it, and for a cash out or a swap
 * the asset and amount its proof made public. Never a note, a recipient, a wallet or
 * a private amount: a payment's asset and amount stay hidden, as on chain.
 *
 * Whether it landed, its block and the vault's fee are read from its receipt when the
 * file is asked for, and kept once read, so each receipt is read once. The fee is the
 * vault's own WithdrawFee log in that transaction, in the asset it names (a cash out's
 * own asset); a payment pays the vault none. A receipt not found yet (or not read in
 * the time a download has) leaves the row "pending"; a later download reads it again.
 *
 * Sends from before this ledger existed come from the partner's counted activity
 * (lib/partners events: the latest 200, landed ones only, as reverted counts are taken
 * back). Deposits are not here: the relay never sends them.
 *
 * Storage (lib/partnersKv, under gloam:partners:v1:):
 *   sent:<id>:<YYYY-MM>     newest-first list of the rows sent that month (UTC), capped, kept 400 days
 *   sentres:<id>:<YYYY-MM>  <chainId>:<hash> -> what its receipt showed (JSON), kept as long
 */
import { decodeEventLog, toEventSelector, type Hex } from "viem";
import { jsonOf, k, kv, type KvCommand } from "./partnersKv";
import { csvLines, partnerAssetInfo, partnerNet, units, type ActivityRecord, type Tier } from "./partners";
import { isNetworkKey, type NetworkKey } from "./networks";
import { VAULT_EVENTS, type ReceiptLog } from "./partnerVerify";
import { vaultsOf } from "./pqVaults";
import { networkForChain, relayPublicClient } from "./relay/server";

export type SentAction = "payment" | "partner_fee" | "cash_out" | "swap" | "swap_refund" | "swap_exit";
export const SENT_ACTIONS: readonly SentAction[] = ["payment", "partner_fee", "cash_out", "swap", "swap_refund", "swap_exit"];
export const SENT_ACTION_LABEL: Record<SentAction, string> = {
  payment: "Payment",
  partner_fee: "Your fee",
  cash_out: "Cash out",
  swap: "Swap",
  swap_refund: "Swap refund",
  swap_exit: "Swap exit",
};

export type SentRow = {
  v: 1;
  /** ms: when the relay sent it. */
  ts: number;
  chainId: number;
  network: NetworkKey;
  /** The vault it was sent to, or that a swap spent from; null for a swap's exit, or not known. */
  vault: string | null;
  action: SentAction;
  /** Lowercase. */
  txHash: string;
  /** A cash out's or a swap's public asset and amount (smallest units); null for anything else. */
  asset: string | null;
  amount: string | null;
  keyId: string | null;
};

export type SentStatus = "landed" | "reverted" | "pending";

/** What a receipt showed, kept per transaction. */
type Resolved = { status: "landed" | "reverted"; block: string; vault: string | null; fee: string | null; asset: string | null; amount: string | null };

export type SentLine = Omit<SentRow, "v"> & { status: SentStatus; block: string | null; fee: string | null; symbol: string | null; decimals: number | null };

const SENT_TTL_SEC = 400 * 86_400;
/** Rows kept per partner per month: far past any partner's month so far, and a bound on what one key can write. */
export const SENT_PER_MONTH_MAX = 50_000;
/** The most months one file covers. */
export const SENT_MONTHS_MAX = 13;
/** Receipts read at once, each one's limit, and the most a download spends reading them. */
const RECEIPT_CONCURRENCY = 8;
const RECEIPT_MS = 5_000;
const RESOLVE_BUDGET_MS = 25_000;

export const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);
const sentKey = (partnerId: string, month: string) => k("sent", partnerId, month);
const resKey = (partnerId: string, month: string) => k("sentres", partnerId, month);
const txField = (chainId: number, hash: string) => `${chainId}:${hash.toLowerCase()}`;

/** Keeps one send. Callers never fail a send over it (lib/partnerRelay catches). */
export async function noteSent(partnerId: string, row: Omit<SentRow, "v">): Promise<void> {
  const key = sentKey(partnerId, monthOf(row.ts));
  const full: SentRow = { v: 1, ...row, txHash: row.txHash.toLowerCase() };
  await kv([
    ["LPUSH", key, JSON.stringify(full)],
    ["LTRIM", key, 0, SENT_PER_MONTH_MAX - 1],
    ["EXPIRE", key, SENT_TTL_SEC],
  ]);
}

/** The UTC months [from, to) touches, oldest first. */
export function monthsIn(from: number, to: number): string[] {
  const out: string[] = [];
  const d = new Date(from);
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth();
  const last = monthOf(Math.max(from, to - 1));
  for (;;) {
    const month = `${y}-${String(m + 1).padStart(2, "0")}`;
    out.push(month);
    if (month >= last || out.length > SENT_MONTHS_MAX) break;
    m++;
    if (m === 12) {
      m = 0;
      y++;
    }
  }
  return out;
}

// ---------------------------------------------------------------- receipts

export type SentReceipt = { status: "success" | "reverted"; blockNumber: bigint; logs: readonly ReceiptLog[] };

export type SentDeps = {
  /** The receipt on that chain, or null when it is not there (yet) or can't be read. */
  receipt: (chainId: number, hash: Hex) => Promise<SentReceipt | null>;
  /** Every vault Gloam serves on that chain: its current one and an old one a move left behind (lib/pqVaults). */
  vaults: (chainId: number) => string[];
  now: () => number;
};

/** The relay's own read-only client. */
export const sentDeps: SentDeps = {
  receipt: async (chainId, hash) => {
    try {
      const r = await Promise.race([
        relayPublicClient(networkForChain(chainId)).getTransactionReceipt({ hash }),
        new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), RECEIPT_MS)),
      ]);
      return { status: r.status, blockNumber: r.blockNumber, logs: r.logs };
    } catch {
      return null;
    }
  },
  vaults: (chainId) => {
    try {
      return vaultsOf(networkForChain(chainId)).map((v) => v.pool);
    } catch {
      return [];
    }
  },
  now: () => Date.now(),
};

const WITHDRAW_FEE = toEventSelector(VAULT_EVENTS.find((e) => e.name === "WithdrawFee")!);
const UNSHIELDED = toEventSelector(VAULT_EVENTS.find((e) => e.name === "Unshielded")!);
const same = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/** What one receipt shows for a row: the vault its logs came from, the vault's fee, and a cash out's asset and amount. Pure. */
export function readReceipt(row: Pick<SentRow, "action" | "asset" | "amount" | "vault">, r: SentReceipt, vaults: readonly string[]): Resolved {
  const block = r.blockNumber.toString();
  if (r.status !== "success") return { status: "reverted", block, vault: row.vault, fee: null, asset: row.asset, amount: row.amount };
  const vaultLogs = r.logs.filter((l) => vaults.some((v) => same(v, l.address)));
  const vault = vaultLogs[0]?.address ?? row.vault;
  let asset = row.asset;
  let amount = row.amount;
  const fees: { asset: string; fee: bigint }[] = [];
  for (const l of vaultLogs) {
    const topic = l.topics[0];
    if (topic !== WITHDRAW_FEE && topic !== UNSHIELDED) continue;
    try {
      const d = decodeEventLog({ abi: VAULT_EVENTS, topics: l.topics as [Hex, ...Hex[]], data: l.data as Hex });
      if (d.eventName === "WithdrawFee") fees.push({ asset: d.args.asset, fee: d.args.fee });
      // a cash out from before this ledger, with no asset kept: the vault's own log has it
      if (d.eventName === "Unshielded" && !asset && (row.action === "cash_out" || row.action === "swap")) {
        asset = d.args.asset;
        amount = d.args.amount.toString();
      }
    } catch {
      /* not the vault's event after all */
    }
  }
  const mine = asset ? fees.filter((f) => same(f.asset, asset)) : fees;
  const fee = mine.reduce((s, f) => s + f.fee, 0n);
  return { status: "landed", block, vault: vault ? vault.toLowerCase() : null, fee: fee.toString(), asset: asset ? asset.toLowerCase() : null, amount };
}

// ---------------------------------------------------------------- reading

const EVENT_ACTION: Partial<Record<ActivityRecord["kind"], SentAction>> = {
  private_payment: "payment",
  cash_out: "cash_out",
  private_swap: "swap",
};

/** A counted record sent with a key, as a row (sends from before the ledger). */
function rowOfEvent(r: ActivityRecord): SentRow | null {
  const action = EVENT_ACTION[r.kind];
  if (!action || (r.source ?? "api") !== "api" || !isNetworkKey(r.network)) return null;
  return {
    v: 1,
    ts: r.ts,
    chainId: r.chainId,
    network: r.network,
    vault: null,
    action,
    txHash: r.txHash.toLowerCase(),
    asset: action === "payment" ? null : (r.asset?.toLowerCase() ?? null),
    amount: action === "payment" ? null : r.amount,
    keyId: r.keyId,
  };
}

function isSentRow(v: unknown): v is SentRow {
  const r = v as SentRow | null;
  return Boolean(
    r &&
      typeof r.ts === "number" &&
      typeof r.chainId === "number" &&
      typeof r.network === "string" &&
      isNetworkKey(r.network) &&
      typeof r.txHash === "string" &&
      SENT_ACTIONS.includes(r.action)
  );
}

function isResolved(v: unknown): v is Resolved {
  const r = v as Resolved | null;
  return Boolean(r && (r.status === "landed" || r.status === "reverted") && typeof r.block === "string");
}

/**
 * The partner's sends in [from, to) on one tier, oldest first, each with what its
 * receipt showed. Reverted sends only with `reverted`. Receipts not yet kept are read
 * now (at most RESOLVE_BUDGET_MS) and kept.
 */
export async function sentLines(
  partnerId: string,
  opts: { from: number; to: number; tier: Tier; reverted?: boolean },
  deps: SentDeps = sentDeps
): Promise<{ lines: SentLine[]; pending: number }> {
  const months = monthsIn(opts.from, opts.to).slice(0, SENT_MONTHS_MAX);
  const cmds: KvCommand[] = [
    ...months.map((m) => ["LRANGE", sentKey(partnerId, m), 0, -1] as KvCommand),
    ...months.map((m) => ["HGETALL", resKey(partnerId, m)] as KvCommand),
    ["LRANGE", k("events", partnerId), 0, -1],
  ];
  const res = await kv(cmds);
  const resolved = new Map<string, Resolved>();
  months.forEach((_, i) => {
    const flat = res[months.length + i];
    if (!Array.isArray(flat)) return;
    for (let j = 0; j + 1 < flat.length; j += 2) {
      const r = jsonOf<Resolved>(flat[j + 1]);
      if (isResolved(r)) resolved.set(String(flat[j]), r);
    }
  });

  const rows = new Map<string, SentRow>();
  const inRange = (r: SentRow) =>
    r.ts >= opts.from && r.ts < opts.to && partnerNet(r.network).testnet === (opts.tier === "testnet");
  months.forEach((_, i) => {
    const list = res[i];
    for (const raw of Array.isArray(list) ? list : []) {
      const r = jsonOf<SentRow>(raw);
      if (!isSentRow(r) || !inRange(r)) continue;
      const key = txField(r.chainId, r.txHash);
      if (!rows.has(key)) rows.set(key, r);
    }
  });
  const events = res[months.length * 2];
  for (const raw of Array.isArray(events) ? events : []) {
    const e = jsonOf<ActivityRecord>(raw);
    const r = e ? rowOfEvent(e) : null;
    if (!r || !inRange(r)) continue;
    const key = txField(r.chainId, r.txHash);
    if (!rows.has(key)) rows.set(key, r);
  }

  // receipts not read yet, newest last, within the budget
  const todo = [...rows.entries()].filter(([key]) => !resolved.has(key));
  const deadline = deps.now() + RESOLVE_BUDGET_MS;
  const fresh: { month: string; field: string; value: Resolved }[] = [];
  let next = 0;
  const worker = async () => {
    while (next < todo.length && deps.now() < deadline) {
      const [key, row] = todo[next++]!;
      const r = await deps.receipt(row.chainId, row.txHash as Hex).catch(() => null);
      if (!r) continue;
      const value = readReceipt(row, r, deps.vaults(row.chainId));
      resolved.set(key, value);
      fresh.push({ month: monthOf(row.ts), field: key, value });
    }
  };
  await Promise.all(Array.from({ length: Math.min(RECEIPT_CONCURRENCY, todo.length) }, worker));
  if (fresh.length) {
    const byMonth = new Map<string, (string | number)[]>();
    for (const f of fresh) {
      const args = byMonth.get(f.month) ?? [];
      args.push(f.field, JSON.stringify(f.value));
      byMonth.set(f.month, args);
    }
    await kv(
      [...byMonth.entries()].flatMap(([month, args]) => [
        ["HSET", resKey(partnerId, month), ...args] as KvCommand,
        ["EXPIRE", resKey(partnerId, month), SENT_TTL_SEC] as KvCommand,
      ])
    ).catch(() => undefined);
  }

  let pending = 0;
  const lines: SentLine[] = [];
  for (const [key, row] of rows) {
    const r = resolved.get(key);
    if (!r) pending++;
    if (r?.status === "reverted" && !opts.reverted) continue;
    const asset = r?.asset ?? row.asset;
    const info = asset ? partnerAssetInfo(row.network, asset) : null;
    const { v: _v, ...rest } = row;
    lines.push({
      ...rest,
      vault: r?.vault ?? row.vault,
      asset,
      amount: r?.amount ?? row.amount,
      status: r?.status ?? "pending",
      block: r?.block ?? null,
      // a payment pays the vault nothing; a pending or reverted send has no fee to show
      fee: r?.status === "landed" ? r.fee : null,
      symbol: info?.symbol ?? null,
      decimals: info?.decimals ?? null,
    });
  }
  lines.sort((a, b) => a.ts - b.ts || a.txHash.localeCompare(b.txHash));
  return { lines, pending };
}

/** The partner's Transactions CSV: one row per transaction, exact amounts in whole tokens. */
export function sentCsv(lines: readonly SentLine[]): string {
  const rows: (string | number | null)[][] = [
    ["Date (UTC)", "Network", "Chain id", "Vault", "Action", "Transaction", "Block", "Token", "Token address", "Amount", "Vault fee", "Status"],
  ];
  for (const l of lines) {
    rows.push([
      new Date(l.ts).toISOString().replace("T", " ").slice(0, 19),
      partnerNet(l.network).name,
      l.chainId,
      l.vault ?? "",
      SENT_ACTION_LABEL[l.action],
      l.txHash,
      l.block ?? "",
      l.symbol ?? "",
      l.asset ?? "",
      units(l.amount, l.decimals),
      // a fee in a token whose decimals are not known stays in smallest units rather than guessed
      l.fee == null ? "" : l.decimals == null ? (l.fee === "0" ? "0" : `${l.fee} (smallest units)`) : units(l.fee, l.decimals),
      l.status === "landed" ? "Landed" : l.status === "reverted" ? "Reverted" : "Pending",
    ]);
  }
  return csvLines(rows);
}

/** The longest range one file covers, in days. */
export const SENT_RANGE_DAYS_MAX = 366;

/**
 * The range a download asks for: ?month=YYYY-MM, or ?from=YYYY-MM-DD&to=YYYY-MM-DD
 * (both days included, UTC), or this month (UTC) when neither is given. Pure.
 */
export function sentRange(q: URLSearchParams, now = Date.now()): { ok: true; from: number; to: number; label: string } | { ok: false; message: string } {
  const month = q.get("month");
  const fromDay = q.get("from");
  const toDay = q.get("to");
  if (month !== null && (fromDay !== null || toDay !== null)) return { ok: false, message: "Send a month, or from and to, not both." };
  if (fromDay === null && toDay === null) {
    const m = month ?? monthOf(now);
    const hit = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(m);
    if (!hit) return { ok: false, message: "month must look like 2026-12." };
    const y = Number(hit[1]);
    const mo = Number(hit[2]);
    return { ok: true, from: Date.UTC(y, mo - 1, 1), to: Date.UTC(y, mo, 1), label: m };
  }
  const day = (raw: string | null) => {
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
    const t = Date.parse(`${raw}T00:00:00Z`);
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === raw ? t : null;
  };
  const from = day(fromDay);
  const to = day(toDay);
  if (from === null || to === null) return { ok: false, message: "from and to must be days like 2026-12-01." };
  if (to < from) return { ok: false, message: "to must not be before from." };
  const end = to + 86_400_000;
  if ((end - from) / 86_400_000 > SENT_RANGE_DAYS_MAX) return { ok: false, message: `A file covers at most ${SENT_RANGE_DAYS_MAX} days.` };
  return { ok: true, from, to: end, label: fromDay === toDay ? fromDay! : `${fromDay}-to-${toDay}` };
}
