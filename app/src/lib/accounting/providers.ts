/**
 * QuickBooks Online (Intuit) and Xero: OAuth 2.0 sign-in, token refresh and
 * revoke, and the company a connection is for. Server only.
 *
 * Each needs its developer app's id, secret and redirect URI in the server's
 * environment (see .env.example). A provider without them is shown as not
 * set up and its routes refuse.
 *
 * QuickBooks runs against Intuit's sandbox unless QBO_ENVIRONMENT=production
 * (an Intuit app needs its production keys approved first). Xero has one API;
 * its Demo Company is the place to try it.
 */
import "server-only";

export type BooksProvider = "quickbooks" | "xero";
export const BOOKS_PROVIDERS: readonly BooksProvider[] = ["quickbooks", "xero"];

export function isBooksProvider(v: unknown): v is BooksProvider {
  return v === "quickbooks" || v === "xero";
}

export type ProviderConfig = {
  provider: BooksProvider;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  scope: string;
  env: "sandbox" | "production";
  /** QuickBooks' API host for this environment; Xero's API. */
  apiBase: string;
};

export const QBO_SANDBOX_API = "https://sandbox-quickbooks.api.intuit.com";
export const QBO_PRODUCTION_API = "https://quickbooks.api.intuit.com";
export const XERO_API = "https://api.xero.com";
/** Granular scopes (required of Xero apps made from March 2026): manual journals, and the organisation's base currency. */
export const XERO_DEFAULT_SCOPES = "offline_access accounting.manualjournals accounting.settings.read";

const env = (name: string) => process.env[name]?.trim() ?? "";

export function providerConfig(p: BooksProvider): ProviderConfig | null {
  if (p === "quickbooks") {
    const clientId = env("QBO_CLIENT_ID");
    const clientSecret = env("QBO_CLIENT_SECRET");
    const redirectUri = env("QBO_REDIRECT_URI");
    if (!clientId || !clientSecret || !redirectUri) return null;
    const production = env("QBO_ENVIRONMENT").toLowerCase() === "production";
    return {
      provider: p,
      clientId,
      clientSecret,
      redirectUri,
      authorizeUrl: "https://appcenter.intuit.com/connect/oauth2",
      tokenUrl: "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
      revokeUrl: "https://developer.api.intuit.com/v2/oauth2/tokens/revoke",
      scope: "com.intuit.quickbooks.accounting",
      env: production ? "production" : "sandbox",
      apiBase: production ? QBO_PRODUCTION_API : QBO_SANDBOX_API,
    };
  }
  const clientId = env("XERO_CLIENT_ID");
  const clientSecret = env("XERO_CLIENT_SECRET");
  const redirectUri = env("XERO_REDIRECT_URI");
  if (!clientId || !clientSecret || !redirectUri) return null;
  return {
    provider: p,
    clientId,
    clientSecret,
    redirectUri,
    authorizeUrl: "https://login.xero.com/identity/connect/authorize",
    tokenUrl: "https://identity.xero.com/connect/token",
    revokeUrl: "https://identity.xero.com/connect/revocation",
    scope: env("XERO_SCOPES") || XERO_DEFAULT_SCOPES,
    env: "production",
    apiBase: XERO_API,
  };
}

// ------------------------------------------------------------------ test seams

type Fetch = typeof fetch;
let fetchOverride: Fetch | null = null;
let clockOverride: (() => number) | null = null;

/** Self-tests: answer the providers' APIs from a mock. Pass null to restore. */
export function setBooksFetch(f: Fetch | null) {
  fetchOverride = f;
}

/** Self-tests: move the server's clock. Pass null to restore. */
export function setBooksClock(c: (() => number) | null) {
  clockOverride = c;
}

export function booksNow(): number {
  return clockOverride ? clockOverride() : Date.now();
}

const TIMEOUT_MS = 10_000;

/** A call to a provider, with a time limit. */
export async function providerFetch(url: string, init: RequestInit): Promise<Response> {
  const f = fetchOverride ?? fetch;
  return f(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
}

export class ProviderError extends Error {
  constructor(
    message: string,
    /** The provider said the sign-in is no longer good: connect again. */
    readonly reconnect = false
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

const NAME: Record<BooksProvider, string> = { quickbooks: "QuickBooks", xero: "Xero" };
export const providerName = (p: BooksProvider) => NAME[p];

// ------------------------------------------------------------------ OAuth

export function authorizeUrl(c: ProviderConfig, state: string): string {
  const u = new URL(c.authorizeUrl);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", c.clientId);
  u.searchParams.set("redirect_uri", c.redirectUri);
  u.searchParams.set("scope", c.scope);
  u.searchParams.set("state", state);
  return u.toString();
}

export type Tokens = { access: string; refresh: string; accessUntil: number };

const basic = (c: ProviderConfig) => `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}`;

async function tokenCall(c: ProviderConfig, form: Record<string, string>): Promise<Tokens> {
  let res: Response;
  try {
    res = await providerFetch(c.tokenUrl, {
      method: "POST",
      headers: { Authorization: basic(c), "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(form).toString(),
    });
  } catch {
    throw new ProviderError(`${NAME[c.provider]} didn't answer. Try again.`);
  }
  const body = (await res.json().catch(() => null)) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
  } | null;
  if (!res.ok || !body?.access_token || !body.refresh_token) {
    const gone = body?.error === "invalid_grant";
    throw new ProviderError(gone ? `${NAME[c.provider]} ended this connection. Connect again.` : `${NAME[c.provider]} refused the sign-in.`, gone);
  }
  const life = Number(body.expires_in);
  return {
    access: body.access_token,
    refresh: body.refresh_token,
    accessUntil: booksNow() + (Number.isFinite(life) && life > 0 ? life : 1800) * 1000,
  };
}

export function exchangeCode(c: ProviderConfig, code: string): Promise<Tokens> {
  return tokenCall(c, { grant_type: "authorization_code", code, redirect_uri: c.redirectUri });
}

/** A new access token. Both providers may hand back a new refresh token too, which replaces the old. */
export function refreshTokens(c: ProviderConfig, refresh: string): Promise<Tokens> {
  return tokenCall(c, { grant_type: "refresh_token", refresh_token: refresh });
}

/** Ends the connection at the provider. Best effort: the tokens are deleted here either way. */
export async function revokeTokens(c: ProviderConfig, refresh: string): Promise<boolean> {
  try {
    const res =
      c.provider === "quickbooks"
        ? await providerFetch(c.revokeUrl, {
            method: "POST",
            headers: { Authorization: basic(c), "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ token: refresh }),
          })
        : await providerFetch(c.revokeUrl, {
            method: "POST",
            headers: { Authorization: basic(c), "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: refresh }).toString(),
          });
    return res.ok;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ the company

/** Xero: the organisation this sign-in just connected (the newest one it can reach). */
export async function xeroTenant(access: string): Promise<{ id: string; name: string }> {
  let res: Response;
  try {
    res = await providerFetch(`${XERO_API}/connections`, {
      headers: { Authorization: `Bearer ${access}`, Accept: "application/json" },
    });
  } catch {
    throw new ProviderError("Xero didn't answer. Try again.");
  }
  const list = (await res.json().catch(() => null)) as
    | { tenantId?: string; tenantType?: string; tenantName?: string; createdDateUtc?: string }[]
    | null;
  const orgs = (Array.isArray(list) ? list : [])
    .filter((t) => t.tenantId && (t.tenantType ?? "ORGANISATION") === "ORGANISATION")
    .sort((a, b) => String(b.createdDateUtc ?? "").localeCompare(String(a.createdDateUtc ?? "")));
  if (!res.ok || !orgs.length) throw new ProviderError("Xero connected no organisation. Connect again and pick one.");
  return { id: orgs[0]!.tenantId!, name: (orgs[0]!.tenantName ?? "Xero organisation").slice(0, 120) };
}

/** QuickBooks: the company's name, for "Connected to …". Falls back to a plain label. */
export async function quickBooksCompanyName(c: ProviderConfig, access: string, realmId: string): Promise<string> {
  try {
    const res = await providerFetch(`${c.apiBase}/v3/company/${encodeURIComponent(realmId)}/companyinfo/${encodeURIComponent(realmId)}?minorversion=75`, {
      headers: { Authorization: `Bearer ${access}`, Accept: "application/json" },
    });
    const body = (await res.json().catch(() => null)) as { CompanyInfo?: { CompanyName?: string } } | null;
    const name = body?.CompanyInfo?.CompanyName?.trim();
    return name ? name.slice(0, 120) : "QuickBooks company";
  } catch {
    return "QuickBooks company";
  }
}
