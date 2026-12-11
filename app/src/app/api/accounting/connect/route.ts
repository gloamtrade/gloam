/**
 * POST /api/accounting/connect  { provider, key }
 *
 * Starts a sign-in at QuickBooks or Xero. Behind NEXT_PUBLIC_ACCOUNTING_CONNECT
 * (404 while it is off). Returns the provider's sign-in URL with a one-time
 * state, and sets that state in an httpOnly cookie for the callback path: the
 * callback goes on only when the URL's state and the cookie agree and the
 * state is still in the store (read once). The browser's connection key is
 * kept, sealed, with the state for ten minutes, so the callback can file the
 * connection under it.
 */
import { authorizeUrl, isBooksProvider, providerConfig, providerName } from "@/lib/accounting/providers";
import { CALLBACK_PATH, STATE_COOKIE, fail, failureOf, jsonBody, ok, rateLimited, switchedOff } from "@/lib/accounting/http";
import { STATE_TTL_SEC, isConnectionKey, newState, saveSignIn, vaultReady } from "@/lib/accounting/vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const off = switchedOff();
  if (off) return off;
  const limited = await rateLimited(req, "books-connect", 10);
  if (limited) return limited;
  const body = await jsonBody(req, 4_000);
  const provider = body?.provider;
  if (!isBooksProvider(provider) || !isConnectionKey(body?.key)) return fail(400, "Send a provider and a connection key.");
  const config = providerConfig(provider);
  if (!config || !vaultReady()) return fail(503, `${providerName(provider)} isn't set up on this server.`);
  try {
    const state = newState();
    await saveSignIn(state, provider, body.key);
    const res = ok({ url: authorizeUrl(config, state) });
    res.cookies.set(STATE_COOKIE, `${provider}.${state}`, {
      httpOnly: true,
      sameSite: "lax",
      secure: new URL(req.url).protocol === "https:",
      path: CALLBACK_PATH,
      maxAge: STATE_TTL_SEC,
    });
    return res;
  } catch (e) {
    return failureOf(e);
  }
}
