/**
 * Where a connection to QuickBooks or Xero is kept: server side, encrypted.
 * Server only.
 *
 * The browser holds a random connection key for each Gloam account (kept with
 * that account's other local data). The server never stores it. It files a
 * connection under a hash of that key, and encrypts the connection (access and
 * refresh tokens, the company it is for) with AES-256-GCM under a key derived
 * from two halves: ACCOUNTING_TOKEN_KEY, a server secret, and the browser's
 * connection key. A copy of the store alone opens nothing, and neither does the
 * server secret alone: a connection is read only while that browser asks.
 * The record is bound to its id and provider (GCM's additional data), so it
 * cannot be moved to another id.
 *
 * Stored in the partner program's store (lib/partnersKv: Upstash Redis in
 * production, in-process locally) under its own prefix, with an expiry a
 * little past the provider's refresh token, renewed on each refresh.
 *
 * Nothing about a payroll run is ever stored: the journal lines are passed
 * through to the provider and dropped (lib/accounting/post).
 */
import "server-only";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "crypto";
import { kv, kv1 } from "../partnersKv";
import type { BooksProvider } from "./providers";

export const BOOKS_PREFIX = "gloam:books:v1:";
/** QuickBooks' refresh token lasts about 100 days from its last use, Xero's 60; the record follows the longer. */
export const CONNECTION_TTL_SEC = 101 * 86_400;
/** How long a sign-in at QuickBooks or Xero may take. */
export const STATE_TTL_SEC = 600;

export type Connection = {
  v: 1;
  provider: BooksProvider;
  access: string;
  refresh: string;
  /** When the access token stops working (ms). */
  accessUntil: number;
  /** QuickBooks' realm id, or Xero's tenant id. */
  org: string;
  orgName: string;
  env: "sandbox" | "production";
  connectedAt: number;
  refreshedAt: number;
};

export class BooksSetupError extends Error {
  constructor(message = "Connecting books isn't set up on this server.") {
    super(message);
    this.name = "BooksSetupError";
  }
}

/** A connection key: 32 random bytes, base64url, as the browser makes it. */
export function isConnectionKey(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
}

/** Where a key's connections are filed: a hash, so the store never holds the key. */
export function connectionId(key: string): string {
  return createHash("sha256").update(`gloam-books-id\0${key}`).digest("hex");
}

const connKey = (id: string, provider: BooksProvider) => `${BOOKS_PREFIX}conn:${id}:${provider}`;
const stateKey = (state: string) => `${BOOKS_PREFIX}state:${createHash("sha256").update(state).digest("hex")}`;

/** ACCOUNTING_TOKEN_KEY: 32 bytes or more, as hex or base64. */
function serverSecret(): Buffer {
  const raw = process.env.ACCOUNTING_TOKEN_KEY?.trim() ?? "";
  let b: Buffer | null = null;
  if (/^[0-9a-fA-F]{64,}$/.test(raw)) b = Buffer.from(raw, "hex");
  else if (/^[A-Za-z0-9+/_-]{43,}={0,2}$/.test(raw)) b = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (!b || b.length < 32) throw new BooksSetupError();
  return b;
}

/** Whether ACCOUNTING_TOKEN_KEY is usable. */
export function vaultReady(): boolean {
  try {
    serverSecret();
    return true;
  } catch {
    return false;
  }
}

function derive(salt: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync("sha256", serverSecret(), salt, info, 32));
}

function seal(plain: string, key: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final(), c.getAuthTag()]);
  return JSON.stringify({ v: 1, iv: iv.toString("base64url"), ct: ct.toString("base64url") });
}

function unseal(blob: unknown, key: Buffer, aad: string): string | null {
  if (typeof blob !== "string") return null;
  try {
    const { iv, ct } = JSON.parse(blob) as { iv: string; ct: string };
    const raw = Buffer.from(ct, "base64url");
    if (raw.length < 17) return null;
    const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

const tokenKey = (clientKey: string, provider: BooksProvider) =>
  derive(Buffer.from(clientKey, "base64url"), `gloam-books-tokens-v1:${provider}`);

/** The sealed form of a connection, as stored (exported for the self-test). */
export function sealConnection(clientKey: string, c: Connection): string {
  return seal(JSON.stringify(c), tokenKey(clientKey, c.provider), `${connectionId(clientKey)}:${c.provider}`);
}

export function openConnection(clientKey: string, provider: BooksProvider, blob: unknown, id = connectionId(clientKey)): Connection | null {
  const plain = unseal(blob, tokenKey(clientKey, provider), `${id}:${provider}`);
  if (!plain) return null;
  try {
    const c = JSON.parse(plain) as Connection;
    return c.v === 1 && c.provider === provider ? c : null;
  } catch {
    return null;
  }
}

export async function saveConnection(clientKey: string, c: Connection): Promise<void> {
  await kv1(["SET", connKey(connectionId(clientKey), c.provider), sealConnection(clientKey, c), "EX", CONNECTION_TTL_SEC]);
}

export async function loadConnection(clientKey: string, provider: BooksProvider): Promise<Connection | null> {
  return openConnection(clientKey, provider, await kv1(["GET", connKey(connectionId(clientKey), provider)]));
}

export async function deleteConnection(clientKey: string, provider: BooksProvider): Promise<boolean> {
  return Number(await kv1(["DEL", connKey(connectionId(clientKey), provider)])) > 0;
}

/** The raw stored value (self-test: what someone with the store would see). */
export async function storedConnection(clientKey: string, provider: BooksProvider): Promise<unknown> {
  return kv1(["GET", connKey(connectionId(clientKey), provider)]);
}

// ------------------------------------------------------------------ sign-in state

/**
 * A sign-in in progress. The state value goes to the provider in the URL and
 * to this browser in an httpOnly cookie; the store keeps only its hash, the
 * provider, and the connection key sealed under a key from the state and the
 * server secret. It is read once (GETDEL) and expires in ten minutes.
 */
export async function saveSignIn(state: string, provider: BooksProvider, clientKey: string): Promise<void> {
  const sealed = seal(clientKey, derive(Buffer.from(state), "gloam-books-state-v1"), provider);
  await kv1(["SET", stateKey(state), JSON.stringify({ p: provider, k: sealed }), "EX", STATE_TTL_SEC]);
}

export async function takeSignIn(state: string, provider: BooksProvider): Promise<{ clientKey: string } | null> {
  const [raw] = await kv([["GETDEL", stateKey(state)]]);
  if (typeof raw !== "string") return null;
  try {
    const { p, k } = JSON.parse(raw) as { p: string; k: string };
    if (p !== provider) return null;
    const clientKey = unseal(k, derive(Buffer.from(state), "gloam-books-state-v1"), provider);
    return clientKey && isConnectionKey(clientKey) ? { clientKey } : null;
  } catch {
    return null;
  }
}

/** A fresh state value: 32 random bytes, base64url. */
export function newState(): string {
  return randomBytes(32).toString("base64url");
}
