/**
 * The browser's side of connecting QuickBooks or Xero (behind
 * NEXT_PUBLIC_ACCOUNTING_CONNECT), and where the books settings are kept.
 *
 * Each Gloam account in this browser has its own random connection key, kept
 * with that account's other local data (lib/accountSlot). The server files the
 * connection under a hash of it and needs it to decrypt the tokens, so the
 * connection is this browser's, for this account. Clearing the browser's data
 * loses the key: connect again (the old tokens expire on the server).
 */
import { scopedKey, writableKey } from "../accountSlot";
import type { Journal } from "../accountingExport";

const KEY_BASE = "gloam.books.key.v1";
export const SETTINGS_BASE = "gloam.books.settings.v1";

export type BooksProviderId = "quickbooks" | "xero";

export type BooksStatus = {
  provider: BooksProviderId;
  /** Set up on this server. */
  ready: boolean;
  connection: { orgName: string; env: "sandbox" | "production"; connectedAt: number } | null;
};

function readKey(): string | null {
  try {
    const k = scopedKey(KEY_BASE);
    const v = k ? localStorage.getItem(k) : null;
    return v && /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** This account's connection key, made on first use. */
function connectionKey(): string {
  const have = readKey();
  if (have) return have;
  const b = crypto.getRandomValues(new Uint8Array(32));
  const key = btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  localStorage.setItem(writableKey(KEY_BASE), key);
  return key;
}

async function call<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`/api/accounting/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: T; error?: { message?: string } } | null;
  if (!res.ok || !json?.ok) throw new Error(json?.error?.message || "That didn't work. Try again.");
  return json.data as T;
}

/** Connected books; none at all when this account has never connected. */
export async function booksStatus(): Promise<BooksStatus[]> {
  const key = readKey();
  return (await call<{ providers: BooksStatus[] }>("status", key ? { key } : {})).providers;
}

/** Off to the provider's sign-in; it sends the browser back to Payroll. */
export async function connectBooks(provider: BooksProviderId): Promise<void> {
  const { url } = await call<{ url: string }>("connect", { provider, key: connectionKey() });
  window.location.assign(url);
}

export async function postToBooks(provider: BooksProviderId, journal: Journal): Promise<{ id: string; note: string }> {
  const key = readKey();
  if (!key) throw new Error("Connect first.");
  return call("post", { provider, key, journal });
}

export async function disconnectBooks(provider: BooksProviderId): Promise<void> {
  const key = readKey();
  if (!key) return;
  await call("disconnect", { provider, key });
}

/** The books settings this account saved (accounts, detail, dates), as JSON, or null. */
export function loadBooksSettingsRaw(): string | null {
  try {
    const k = scopedKey(SETTINGS_BASE);
    return k ? localStorage.getItem(k) : null;
  } catch {
    return null;
  }
}

export function saveBooksSettingsRaw(json: string) {
  try {
    localStorage.setItem(writableKey(SETTINGS_BASE), json);
  } catch {
    // signed out, or storage full: the settings just aren't kept
  }
}
