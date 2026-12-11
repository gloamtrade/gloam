/**
 * POST /api/accounting/disconnect  { key, provider }
 *
 * Ends a connection: revokes the tokens at QuickBooks or Xero (best effort)
 * and deletes them here, whatever the provider says. Behind
 * NEXT_PUBLIC_ACCOUNTING_CONNECT.
 */
import { isBooksProvider, providerConfig, revokeTokens } from "@/lib/accounting/providers";
import { fail, failureOf, jsonBody, ok, rateLimited, switchedOff } from "@/lib/accounting/http";
import { deleteConnection, isConnectionKey, loadConnection } from "@/lib/accounting/vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const off = switchedOff();
  if (off) return off;
  const limited = await rateLimited(req, "books-disconnect", 10);
  if (limited) return limited;
  const body = await jsonBody(req, 4_000);
  const provider = body?.provider;
  if (!isBooksProvider(provider) || !isConnectionKey(body?.key)) return fail(400, "Send a provider and a connection key.");
  try {
    const conn = await loadConnection(body.key, provider).catch(() => null);
    const config = providerConfig(provider);
    const revoked = conn && config ? await revokeTokens(config, conn.refresh) : false;
    const deleted = await deleteConnection(body.key, provider);
    return ok({ deleted, revoked });
  } catch (e) {
    return failureOf(e);
  }
}
