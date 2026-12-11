/**
 * POST /api/accounting/status  { key }
 *
 * Which books this browser's connection key is connected to, and which are
 * set up on this server. With no key (a browser that never connected), only
 * the second. Behind NEXT_PUBLIC_ACCOUNTING_CONNECT. A POST, so
 * the key never sits in a URL or a log.
 */
import { BOOKS_PROVIDERS, providerConfig } from "@/lib/accounting/providers";
import { fail, failureOf, jsonBody, ok, rateLimited, switchedOff } from "@/lib/accounting/http";
import { isConnectionKey, loadConnection, vaultReady } from "@/lib/accounting/vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const off = switchedOff();
  if (off) return off;
  const limited = await rateLimited(req, "books-status", 60);
  if (limited) return limited;
  const body = await jsonBody(req, 4_000);
  if (!body || (body.key !== undefined && !isConnectionKey(body.key))) return fail(400, "Send a connection key.");
  const key = isConnectionKey(body.key) ? body.key : null;
  try {
    const ready = vaultReady();
    const providers = await Promise.all(
      BOOKS_PROVIDERS.map(async (provider) => {
        const set = ready && providerConfig(provider) !== null;
        const c = set && key ? await loadConnection(key, provider) : null;
        return {
          provider,
          ready: set,
          connection: c ? { orgName: c.orgName, env: c.env, connectedAt: c.connectedAt } : null,
        };
      })
    );
    return ok({ providers });
  } catch (e) {
    return failureOf(e);
  }
}
