/**
 * Whether the app offers to connect QuickBooks Online or Xero directly and
 * post a paid run's journal entry there. Off unless NEXT_PUBLIC_ACCOUNTING_CONNECT
 * is "1", "true", "on" or "yes" (any case). Off, the routes under
 * /api/accounting answer 404 and the app shows the file downloads alone.
 *
 * No imports, so client and server can both read it.
 */
export function accountingConnectFrom(raw: string | undefined): boolean {
  return /^(1|true|on|yes)$/i.test((raw ?? "").trim());
}

/** Read on each call (the server's routes) and inlined at build (the app). */
export function accountingConnectOn(): boolean {
  return accountingConnectFrom(process.env.NEXT_PUBLIC_ACCOUNTING_CONNECT);
}
