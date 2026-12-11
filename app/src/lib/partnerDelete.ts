/**
 * Admin only: deletes a partner account for good. Server only.
 *
 * Remove (lib/partnerRemove) ends an account and keeps its history under its id.
 * Delete takes everything the partner store holds for it, so nothing of it is left
 * to read, count or sign in to. On-chain history is not touched: only Gloam's own
 * records of it go.
 *
 * What goes, all under gloam:partners:v1:
 *   the account   partner:<id>, relay-approved:<id>, name-ok:<id>, hidden:<id>,
 *                 logo:<id>, logo-meta:<id>, removed:<id> (an account removed
 *                 earlier can be deleted too)
 *   API keys      partnerkeys:<id>, and for each key keyrec, keyused, keylock, its
 *                 rate window, and key:<hash> while it still names this account
 *   link codes    links:<id>, links-live:<id>, and link:<code> for each of its codes
 *   addresses     addrs:<id>, and addr-owner:<chain>:<address> it still holds
 *   activity      events:<id>, stats2:<id>, day2:<id>:<day>, v2:<id>, v2lock:<id>,
 *                 and the older stats:<id> and day:<id>:<day>
 *   transactions  tx:<chain>:<hash> and txrec:<chain>:<hash> claimed for it, found in
 *                 its activity list and its relay ledger (sent:<id>:<month>,
 *                 sentres:<id>:<month>, both deleted too)
 *   fees          feesum:<id>, feelog:<id>, and feetx:<chain>:<hash> counted for it
 *   the wallet    owner:<address>, and removed-owner:<address> when it names this
 *                 account, so the wallet can sign up again as a new account
 *   the list      its id in partners, so it leaves the list and the totals
 *
 * An entry kept under a shared name (a wallet, an address, a transaction, a key's
 * hash, a code) goes only while it still names this account: a wallet that already
 * made a new account, or an address another partner proved since, keeps its own.
 *
 * Order: first the removal mark, which shuts the account everywhere at once
 * (getPartner reads it as no account, so its keys are refused and its codes count
 * for nobody); then everything above; the list entry, the record and the mark last.
 * A delete that stopped partway is still listed and the next call finishes it. Once
 * it is done, nothing names the id and a second call finds nothing (null).
 *
 * Not reachable from the account, so left to lapse on their own, and read for
 * nothing once it is gone: a link's short bindings (reg, relaytx, relayspend: an
 * hour to a week; a scheduled cash out's jobcode: 100 days), which name a code that
 * no longer resolves, so they count for nobody; claims older than what its activity
 * list (the latest 200) and relay ledger still show, which lapse within 400 days, and
 * which reverseActivity never writes counters back for; and day counters of days no
 * record of it names, which lapse within 120 days. None is in the list or the totals.
 */
import { isPartnerId, type ActivityRecord, type Partner } from "./partners";
import { jsonOf, k, kv, kv1, type KvCommand } from "./partnersKv";
import { KEY_RATE_WINDOW_SEC, type ApiKeyRecord } from "./apiKeys";
import type { LinkCode } from "./partnerLinks";
import type { AddressList } from "./partnerAddresses";
import type { RemovedPartner } from "./partnerRemove";

/** Day counters are kept 120 days (lib/partners): one more on each side covers any clock. */
const DAY_SPAN = 122;
/** The relay ledger keeps a month 400 days (lib/partnerSent): fifteen months covers it. */
const MONTH_SPAN = 15;
/** Commands per round trip, so a busy account's delete stays well inside a request's size. */
const CHUNK = 500;

export type DeleteResult = {
  id: string;
  owner: string;
  name: string;
  deletedAt: number;
  /** API key records deleted, revoked ones too. */
  keys: number;
  /** Link codes deleted, live and past ones. */
  codes: number;
  /** Receiving addresses on its list. */
  addresses: number;
  /** Activity records in its list. */
  activity: number;
  /** Transaction claims and counts freed (tx, txrec and feetx entries that named it). */
  claims: number;
};

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The UTC days from `from` to `to`, both included. */
function daysBetween(from: number, to: number): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${utcDay(from)}T00:00:00Z`); t <= to; t += 86_400_000) out.push(utcDay(t));
  return out;
}

/** The last `n` UTC months up to the one after `now`, as YYYY-MM. */
function monthsBack(now: number, n: number): string[] {
  const d = new Date(now);
  const out: string[] = [];
  for (let i = -1; i < n; i++) {
    const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    out.push(m.toISOString().slice(0, 7));
  }
  return out;
}

/** How a transaction is written in keys: an EVM hash lowercased, a Solana signature as it is (lib/partners). */
function txTag(txHash: string): string {
  return txHash.startsWith("0x") ? txHash.toLowerCase() : txHash;
}

async function inChunks(cmds: KvCommand[]): Promise<unknown[]> {
  const out: unknown[] = [];
  for (let i = 0; i < cmds.length; i += CHUNK) out.push(...(await kv(cmds.slice(i, i + CHUNK))));
  return out;
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Deletes the account and everything the store holds for it (see the top of this file). Null when there is no such account. */
export async function deletePartner(id: string, now = Date.now()): Promise<DeleteResult | null> {
  if (!isPartnerId(id)) return null;
  const [raw, rawMark] = await kv([
    ["GET", k("partner", id)],
    ["GET", k("removed", id)],
  ]);
  const record = jsonOf<Partner>(raw);
  const mark = jsonOf<RemovedPartner>(rawMark);
  if (!record && !mark) return null;
  const owner = (record?.owner ?? mark!.owner).toLowerCase();
  const name = record?.name ?? mark!.name;

  // 1. shut it first: from here on it reads as no account everywhere
  if (!mark) {
    const shut: RemovedPartner = { id, owner, name, createdAt: record!.createdAt ?? null, removedAt: now };
    await kv1(["SET", k("removed", id), JSON.stringify(shut)]);
  }

  // 2. what it holds, by its own keys
  const months = monthsBack(now, MONTH_SPAN);
  const first = await kv([
    ["SMEMBERS", k("partnerkeys", id)],
    ["SMEMBERS", k("links", id)],
    ["SMEMBERS", k("links-live", id)],
    ["GET", k("addrs", id)],
    ["LRANGE", k("events", id), 0, -1],
    ["LRANGE", k("feelog", id), 0, -1],
    ["GET", k("owner", owner)],
    ["GET", k("removed-owner", owner)],
    ...months.map((m) => ["LRANGE", k("sent", id, m), 0, -1] as KvCommand),
  ]);
  const keyIds = list(first[0]);
  const codes = [...new Set([...list(first[1]), ...list(first[2])])];
  const addrs = jsonOf<AddressList>(first[3]) ?? {};
  const events = list(first[4])
    .map((r) => jsonOf<ActivityRecord>(r))
    .filter((r): r is ActivityRecord => Boolean(r && typeof r.txHash === "string" && Number.isFinite(r.chainId)));
  const fees = list(first[5])
    .map((r) => jsonOf<{ chainId?: unknown; txHash?: unknown }>(r))
    .filter((r): r is { chainId: number; txHash: string } => Boolean(r && typeof r.txHash === "string" && typeof r.chainId === "number"));
  const ownerClaim = first[6];
  const notice = jsonOf<{ id?: unknown }>(first[7]);
  const sent = months.flatMap((_, i) =>
    list(first[8 + i])
      .map((r) => jsonOf<{ chainId?: unknown; txHash?: unknown }>(r))
      .filter((r): r is { chainId: number; txHash: string } => Boolean(r && typeof r.txHash === "string" && typeof r.chainId === "number"))
  );

  // every transaction it may hold a claim on, once each
  const txs = new Map<string, { chainId: number; hash: string }>();
  for (const t of [...events, ...sent]) {
    const hash = txTag(t.txHash);
    txs.set(`${t.chainId}:${hash}`, { chainId: t.chainId, hash });
  }
  const feeTxs = new Map<string, { chainId: number; hash: string }>();
  for (const f of fees) feeTxs.set(`${f.chainId}:${f.txHash.toLowerCase()}`, { chainId: f.chainId, hash: f.txHash.toLowerCase() });
  const proven = Object.entries(addrs).flatMap(([chain, byAddr]) =>
    Object.entries(byAddr ?? {})
      .filter(([, e]) => e?.verifiedAt)
      .map(([a]) => k("addr-owner", chain, a.toLowerCase()))
  );
  const addressCount = Object.values(addrs).reduce((n, byAddr) => n + Object.keys(byAddr ?? {}).length, 0);

  // 3. what names it under a shared name: read, so only what is still its own goes
  const txList = [...txs.values()];
  const feeList = [...feeTxs.values()];
  const second = await inChunks([
    ...keyIds.map((kid) => ["GET", k("keyrec", kid)] as KvCommand),
    ...codes.map((c) => ["GET", k("link", c)] as KvCommand),
    ...proven.map((key) => ["GET", key] as KvCommand),
    ...txList.flatMap((t) => [["GET", k("tx", t.chainId, t.hash)], ["GET", k("txrec", t.chainId, t.hash)]] as KvCommand[]),
    ...feeList.map((t) => ["GET", k("feetx", t.chainId, t.hash)] as KvCommand),
  ]);
  let at = 0;
  const keyRecs = keyIds.map(() => jsonOf<ApiKeyRecord>(second[at++]));
  const codeRecs = codes.map(() => jsonOf<LinkCode>(second[at++]));
  const holders = proven.map(() => second[at++]);
  const claims = txList.map(() => ({ tx: second[at++], rec: jsonOf<{ partnerId?: unknown }>(second[at++]) }));
  const feeClaims = feeList.map(() => second[at++]);

  const hashes = keyRecs.flatMap((r) => (r && r.partnerId === id && typeof r.hash === "string" ? [r.hash] : []));
  const indexes = hashes.length ? await kv(hashes.map((h) => ["GET", k("key", h)] as KvCommand)) : [];

  // 4. delete
  const dels: string[] = [];
  const window = Math.floor(now / 1000 / KEY_RATE_WINDOW_SEC);
  keyIds.forEach((kid, i) => {
    const r = keyRecs[i];
    // a record that names another account is not this one's (as lib/apiKeys reads it)
    if (!r || r.partnerId === id) dels.push(k("keyrec", kid));
    dels.push(k("keyused", kid), k("keylock", kid), k("rl", kid, window), k("rl", kid, window - 1));
  });
  hashes.forEach((h, i) => {
    if (jsonOf<{ partnerId?: unknown }>(indexes[i])?.partnerId === id) dels.push(k("key", h));
  });
  codes.forEach((c, i) => {
    if (codeRecs[i]?.partnerId === id) dels.push(k("link", c));
  });
  proven.forEach((key, i) => {
    if (holders[i] === id) dels.push(key);
  });
  let freed = 0;
  txList.forEach((t, i) => {
    const c = claims[i]!;
    if (c.tx === id) {
      dels.push(k("tx", t.chainId, t.hash));
      freed++;
    }
    if (c.rec?.partnerId === id) dels.push(k("txrec", t.chainId, t.hash));
  });
  feeList.forEach((t, i) => {
    if (feeClaims[i] === id) {
      dels.push(k("feetx", t.chainId, t.hash));
      freed++;
    }
  });
  // its day counters: the last 120 days, and any day a record of it names
  const days = new Set(daysBetween(now - DAY_SPAN * 86_400_000, now + 86_400_000));
  for (const r of events) if (Number.isFinite(r.ts)) days.add(utcDay(r.ts));
  for (const d of days) dels.push(k("day2", id, d), k("day", id, d));
  for (const m of months) dels.push(k("sent", id, m), k("sentres", id, m));
  dels.push(
    k("partnerkeys", id),
    k("links", id),
    k("links-live", id),
    k("addrs", id),
    k("events", id),
    k("stats2", id),
    k("stats", id),
    k("v2", id),
    k("v2lock", id),
    k("feesum", id),
    k("feelog", id),
    k("relay-approved", id),
    k("name-ok", id),
    k("hidden", id),
    k("logo", id),
    k("logo-meta", id)
  );
  // the wallet: its claim and its notice, unless they already name a newer account
  if (ownerClaim === id) dels.push(k("owner", owner));
  if (notice?.id === id) dels.push(k("removed-owner", owner));
  await inChunks(dels.map((key) => ["DEL", key] as KvCommand));

  // 5. last: off the list, then the record and the mark
  await kv([
    ["SREM", k("partners"), id],
    ["DEL", k("partner", id)],
    ["DEL", k("removed", id)],
  ]);

  return {
    id,
    owner,
    name,
    deletedAt: now,
    keys: keyIds.length,
    codes: codes.length,
    addresses: addressCount,
    activity: events.length,
    claims: freed,
  };
}
