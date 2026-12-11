/**
 * Where the names desk keeps quotes and payments in production: the Upstash
 * Redis the relay uses (lib/relay/scheduledStore has the same shape). Server only.
 *
 *   gloam:names:q:<id>            a quote, JSON (QUOTE_TTL_SEC)
 *   gloam:names:qpaid:<id>        the payment that holds the quote (SET NX, so one only)
 *   gloam:names:qpays:<id>        payments that named the quote (a list)
 *   gloam:names:p:<key>           a payment, JSON with its notes sealed (PAYMENT_TTL_SEC)
 *   gloam:names:active            payments still moving (a set)
 *   gloam:names:cur:<chain>:<vault>  the last block scanned on a vault
 *   gloam:names:lock              one run at a time
 *   gloam:names:n:<bucket>:...    counters for the limits
 *
 * A payment's notes are its money until it is moved, so the payer's note and
 * the desk's fresh notes are sealed with AES-256-GCM under
 * GLOAM_NAMES_DESK_SEAL_KEY (32 bytes, hex or base64) and bound to the
 * payment's key, so a seal can't be copied onto another record. Without the
 * key the desk does not run (lib/namesDeskServer deskConfig).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "crypto";
import type { DeskNote, DeskStore, DeskVault, PaymentRecord, QuoteRecord } from "./namesDesk";

const PREFIX = "gloam:names:";
const ACTIVE = `${PREFIX}active`;
const LOCK = `${PREFIX}lock`;
const QUOTE_TTL_SEC = 30 * 86_400;
const PAYMENT_TTL_SEC = 180 * 86_400;
const REDIS_TIMEOUT_MS = 5_000;

export const SEAL_KEY_ENV = "GLOAM_NAMES_DESK_SEAL_KEY";

/** The seal key's 32 bytes, or null when it is not set or not 32 bytes. */
export function sealKeyBytes(raw = process.env[SEAL_KEY_ENV]): Buffer | null {
  const s = raw?.trim();
  if (!s) return null;
  const bytes = /^[0-9a-fA-F]{64}$/.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64");
  return bytes.length === 32 ? bytes : null;
}

/** `nd1.<key id>.<iv>.<ciphertext>.<tag>` */
export function sealNote(note: DeskNote, bound: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(bound, "utf8"));
  const body = Buffer.concat([c.update(JSON.stringify(note), "utf8"), c.final()]);
  const id = createHash("sha256").update(key).digest("hex").slice(0, 8);
  return ["nd1", id, iv.toString("base64url"), body.toString("base64url"), c.getAuthTag().toString("base64url")].join(".");
}

export function openNote(sealed: string, bound: string, key: Buffer): DeskNote {
  const [v, , iv, body, tag, extra] = sealed.split(".");
  if (v !== "nd1" || !iv || !body || !tag || extra !== undefined) throw new Error("not a names desk seal");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), { authTagLength: 16 });
  d.setAAD(Buffer.from(bound, "utf8"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  const plain = Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
  return JSON.parse(plain) as DeskNote;
}

type Stored = Omit<PaymentRecord, "received" | "fresh"> & { received: string; fresh: string[] };

function toStored(p: PaymentRecord, key: Buffer): Stored {
  return { ...p, received: sealNote(p.received, `${p.key}|received`, key), fresh: p.fresh.map((f) => sealNote(f, `${p.key}|fresh`, key)) };
}

function fromStored(s: Stored, key: Buffer): PaymentRecord {
  return { ...s, received: openNote(s.received, `${s.key}|received`, key), fresh: s.fresh.map((f) => openNote(f, `${s.key}|fresh`, key)) };
}

async function redis(args: (string | number)[]): Promise<unknown> {
  const url = process.env.UPSTASH_REDIS_REST_URL!.trim().replace(/\/$/, "");
  const token = process.env.UPSTASH_REDIS_REST_TOKEN!.trim();
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    cache: "no-store",
    signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`redis ${res.status}`);
  const json = (await res.json()) as { result?: unknown; error?: string };
  if (json.error) throw new Error("redis: command failed");
  return json.result ?? null;
}

const RELEASE = 'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

/** KEYS: the payment. ARGV: the JSON, the rev it replaces, ttl. 1 when written. */
const SAVE_IF_REV = [
  'local cur = redis.call("GET", KEYS[1])',
  "if not cur then return 0 end",
  'local rev = cjson.decode(cur)["rev"]',
  "if tostring(rev) ~= ARGV[2] then return 0 end",
  'redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[3])',
  "return 1",
].join("\n");

/** KEYS: the payment, the active set. ARGV: the JSON, its key, ttl. 1 when added. */
const ADD = [
  'if redis.call("SET", KEYS[1], ARGV[1], "NX", "EX", ARGV[3]) then',
  '  redis.call("SADD", KEYS[2], ARGV[2])',
  "  return 1",
  "end",
  "return 0",
].join("\n");

const vaultKey = (v: DeskVault) => `${PREFIX}cur:${v.chainId}:${v.pool.toLowerCase()}`;

export function redisDeskStore(key: Buffer): DeskStore {
  return {
    async getQuote(id) {
      const raw = await redis(["GET", `${PREFIX}q:${id}`]);
      return typeof raw === "string" ? (JSON.parse(raw) as QuoteRecord) : null;
    },
    async addQuote(q) {
      const ok = await redis(["SET", `${PREFIX}q:${q.id}`, JSON.stringify(q), "NX", "EX", QUOTE_TTL_SEC]);
      if (ok !== "OK") throw new Error("quote id taken");
    },
    async claimQuote(id, k) {
      const ok = await redis(["SET", `${PREFIX}qpaid:${id}`, k, "NX", "EX", PAYMENT_TTL_SEC]);
      if (ok === "OK") return k;
      const cur = await redis(["GET", `${PREFIX}qpaid:${id}`]);
      if (typeof cur !== "string") throw new Error("quote claim unreadable");
      return cur;
    },
    async quotePaidBy(id) {
      const cur = await redis(["GET", `${PREFIX}qpaid:${id}`]);
      return typeof cur === "string" ? cur : null;
    },
    async linkPayment(quoteId, k) {
      const list = `${PREFIX}qpays:${quoteId}`;
      const n = Number(await redis(["RPUSH", list, k]));
      await redis(["EXPIRE", list, PAYMENT_TTL_SEC]);
      return n;
    },
    async quotePayments(quoteId) {
      const raw = await redis(["LRANGE", `${PREFIX}qpays:${quoteId}`, 0, 50]);
      return Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === "string"))] : [];
    },
    async getPayment(k) {
      const raw = await redis(["GET", `${PREFIX}p:${k}`]);
      return typeof raw === "string" ? fromStored(JSON.parse(raw) as Stored, key) : null;
    },
    async addPayment(p) {
      const r = await redis(["EVAL", ADD, 2, `${PREFIX}p:${p.key}`, ACTIVE, JSON.stringify(toStored(p, key)), p.key, PAYMENT_TTL_SEC]);
      return Number(r) === 1;
    },
    async savePayment(p) {
      const r = await redis(["EVAL", SAVE_IF_REV, 1, `${PREFIX}p:${p.key}`, JSON.stringify(toStored(p, key)), String(p.rev - 1), PAYMENT_TTL_SEC]);
      return Number(r) === 1;
    },
    async active() {
      const raw = await redis(["SMEMBERS", ACTIVE]);
      return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
    },
    async settle(k) {
      await redis(["SREM", ACTIVE, k]);
    },
    async cursor(v) {
      const raw = await redis(["GET", vaultKey(v)]);
      return typeof raw === "string" && /^\d+$/.test(raw) ? BigInt(raw) : null;
    },
    async setCursor(v, block) {
      await redis(["SET", vaultKey(v), block.toString()]);
    },
    async startCursor(v, block) {
      await redis(["SET", vaultKey(v), block.toString(), "NX"]);
    },
    async lock(ttlMs) {
      const token = randomUUID();
      const ok = await redis(["SET", LOCK, token, "NX", "PX", ttlMs]);
      return ok === "OK" ? token : null;
    },
    async unlock(token) {
      await redis(["EVAL", RELEASE, 1, LOCK, token]).catch(() => undefined);
    },
    async count(bucket, subject, windowSec, now) {
      const slot = Math.floor(now / 1000 / windowSec);
      const k = `${PREFIX}n:${bucket}:${createHash("sha256").update(subject).digest("hex").slice(0, 24)}:${slot}`;
      const n = Number(await redis(["INCR", k]));
      if (n === 1) await redis(["EXPIRE", k, windowSec * 2]).catch(() => undefined);
      return n;
    },
  };
}
