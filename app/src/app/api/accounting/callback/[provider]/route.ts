/**
 * GET /api/accounting/callback/quickbooks | /xero
 *
 * Where QuickBooks or Xero sends the browser back after sign-in. Behind
 * NEXT_PUBLIC_ACCOUNTING_CONNECT (404 while it is off). Goes on only when
 * the state in the URL matches this browser's cookie and is still in the
 * store (read once, so a link can't be replayed or sent to someone else).
 * Then it trades the code for tokens, finds the company, saves the
 * connection encrypted (lib/accounting/vault), and sends the browser back to
 * Payroll with the outcome in `?books=`.
 */
import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import {
  booksNow,
  exchangeCode,
  isBooksProvider,
  providerConfig,
  quickBooksCompanyName,
  xeroTenant,
} from "@/lib/accounting/providers";
import { CALLBACK_PATH, STATE_COOKIE, cookieOf, fail, rateLimited, switchedOff } from "@/lib/accounting/http";
import { saveConnection, takeSignIn } from "@/lib/accounting/vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const off = switchedOff();
  if (off) return off;
  const { provider } = await ctx.params;
  if (!isBooksProvider(provider)) return fail(404, "Not found.");
  const limited = await rateLimited(req, "books-callback", 20);
  if (limited) return limited;

  const url = new URL(req.url);
  const back = (outcome: string) => {
    const to = new URL("/app/payroll", url.origin);
    to.searchParams.set("books", outcome);
    to.searchParams.set("with", provider);
    const res = NextResponse.redirect(to, 303);
    res.headers.set("Cache-Control", "no-store");
    res.cookies.set(STATE_COOKIE, "", { httpOnly: true, sameSite: "lax", path: CALLBACK_PATH, maxAge: 0 });
    return res;
  };

  const state = url.searchParams.get("state") ?? "";
  const cookie = cookieOf(req, STATE_COOKIE) ?? "";
  // the cookie ties the sign-in to the browser that started it: no cookie, or another one, and nothing happens
  if (!state || !cookie || !same(cookie, `${provider}.${state}`)) return back("expired");
  const signIn = await takeSignIn(state, provider).catch(() => null);
  if (!signIn) return back("expired");
  if (url.searchParams.get("error")) return back("denied");
  const code = url.searchParams.get("code") ?? "";
  const config = providerConfig(provider);
  if (!code || !config) return back("failed");

  try {
    const tokens = await exchangeCode(config, code);
    let org: { id: string; name: string };
    if (provider === "quickbooks") {
      const realmId = url.searchParams.get("realmId") ?? "";
      if (!/^\d{1,32}$/.test(realmId)) return back("failed");
      org = { id: realmId, name: await quickBooksCompanyName(config, tokens.access, realmId) };
    } else {
      org = await xeroTenant(tokens.access);
    }
    const now = booksNow();
    await saveConnection(signIn.clientKey, {
      v: 1,
      provider,
      access: tokens.access,
      refresh: tokens.refresh,
      accessUntil: tokens.accessUntil,
      org: org.id,
      orgName: org.name,
      env: config.env,
      connectedAt: now,
      refreshedAt: now,
    });
    return back("connected");
  } catch {
    // nothing about the failure goes in the URL; the person can try again
    return back("failed");
  }
}
