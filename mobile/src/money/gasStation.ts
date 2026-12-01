/**
 * Gas-free deposits for a Gloam wallet with no ETH, the way gloam.trade does it
 * (app/src/lib/embeddedGas.ts, ported as-is): Turnkey's gas station sends the
 * call and Gloam's Turnkey account pays the fee. Only two calls ever qualify:
 * the deposit into that chain's Gloam vault, and the approve on a token Add
 * lists there that lets the vault take it (sponsorableCall). Anything else is
 * the wallet's own to pay for.
 *
 * A sponsored send ends in one of two ways the app must tell apart:
 *  - GasNotSent: Turnkey refused the first submit before any work, so nothing
 *    went out and what was saved ahead of the send can go.
 *  - GasMaybeSent: Turnkey took it, or might have, and the outcome is unknown.
 *    What was saved stays: the send may still land, and the balance settles
 *    it once the vault shows the deposit.
 */
import { decodeFunctionData, isAddress, isAddressEqual, parseAbi, toFunctionSelector, type Address, type Hex } from 'viem';

export class GasNotSent extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GasNotSent';
  }
}

export class GasMaybeSent extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'GasMaybeSent';
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

const VAULT_ABI = parseAbi([
  'function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof)',
  'function shield(address asset, uint256 amount, bytes32 commitment)',
]);
const APPROVE_ABI = parseAbi(['function approve(address spender, uint256 amount) returns (bool)']);
const DEPOSIT_SELECTORS = new Set<string>(VAULT_ABI.map((f) => toFunctionSelector(f).toLowerCase()));
const APPROVE_SELECTOR: string = toFunctionSelector(APPROVE_ABI[0]).toLowerCase();

/** What a sponsored send may call on a chain: its Gloam vault, and the tokens Add lists there. */
export type SponsorTargets = { vault: Address; tokens: readonly Address[] };

/** The only calls Gloam pays a Gloam wallet's fee for (web sponsorableCall). */
export function sponsorableCall(p: { to: string; data?: Hex; value: bigint; targets: SponsorTargets | null }): boolean {
  const vault = p.targets?.vault;
  if (!vault || !isAddress(p.to) || !p.data || p.data.length < 10) return false;
  const selector = p.data.slice(0, 10).toLowerCase();
  if (DEPOSIT_SELECTORS.has(selector)) {
    if (!isAddressEqual(p.to as Address, vault)) return false;
    try {
      decodeFunctionData({ abi: VAULT_ABI, data: p.data });
      return true;
    } catch {
      return false;
    }
  }
  if (selector === APPROVE_SELECTOR && p.value === 0n) {
    if (!p.targets!.tokens.some((t) => isAddress(t) && isAddressEqual(t, p.to as Address))) return false;
    try {
      const { args } = decodeFunctionData({ abi: APPROVE_ABI, data: p.data });
      return isAddressEqual(args[0], vault);
    } catch {
      return false;
    }
  }
  return false;
}

export const sponsorRefusedText = (coin: string) =>
  `Network fees for this wallet aren't covered right now, so nothing was sent. Send it a little ${coin}, or add money with a claim link.`;
export const SPONSOR_SLOW_TEXT = 'The network fee service took this, but no transaction showed up yet. Check your activity in a minute before trying again.';
export const SPONSOR_FAILED_TEXT = "The network fee service couldn't finish this send. Check your activity before trying again: it may still have gone out.";
export const SPONSOR_UNSURE_TEXT = "The network fee service didn't confirm this send. It may still go through: check your activity in a minute before trying again.";

/** Turnkey's documented "refused before any work" answers (web REFUSED_GRPC, REFUSED_TURNKEY). */
const REFUSED_GRPC = new Set([3, 5, 7, 8, 16]);
const REFUSED_TURNKEY = new Set([
  'REQUEST_INVALID',
  'INVALID_TRANSACTION',
  'INVALID_ORGANIZATION_ID',
  'ORGANIZATION_MISMATCH',
  'UNAUTHENTICATED',
  'SIGNATURE_MISSING',
  'SIGNATURE_INVALID',
  'API_KEY_EXPIRED',
  'FORBIDDEN',
  'REQUEST_NOT_AUTHORIZED',
  'INVALID_ACTIVITY_CALLER',
  'ORGANIZATION_NOT_FOUND',
  'PUBLIC_KEY_NOT_FOUND',
  'CREDENTIAL_NOT_FOUND',
  'RATE_LIMIT_EXCEEDED',
  'SIGNING_QUOTA_EXCEEDED',
]);

function turnkeyErrorCodes(body: unknown): string[] {
  const b = body as { turnkeyErrorCode?: unknown; details?: unknown } | null;
  const out: string[] = [];
  if (typeof b?.turnkeyErrorCode === 'string') out.push(b.turnkeyErrorCode);
  if (Array.isArray(b?.details)) {
    for (const d of b.details) {
      const c = (d as { turnkeyErrorCode?: unknown } | null)?.turnkeyErrorCode;
      if (typeof c === 'string') out.push(c);
    }
  }
  return out;
}

/** Whether the first submit was refused before Turnkey did any work. Never for a later call. */
export function submitRefused(status: number, body: unknown): boolean {
  if (status < 400 || status >= 500) return false;
  const turnkey = turnkeyErrorCodes(body);
  if (turnkey.length) return turnkey.every((c) => REFUSED_TURNKEY.has(c));
  const code = (body as { code?: unknown } | null)?.code;
  return typeof code === 'number' && REFUSED_GRPC.has(code);
}

export type SponsorStatus = { txStatus?: string; eth?: { txHash?: string }; error?: { message?: string }; txError?: string };

/** Waits for a sponsored send's hash. A failure here never means nothing went out. */
export async function waitForSponsoredHash(
  getStatus: () => Promise<SponsorStatus>,
  { intervalMs = 700, timeoutMs = 120_000, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now = Date.now } = {},
): Promise<Hex> {
  const end = now() + timeoutMs;
  for (;;) {
    const s = await getStatus().catch(() => null);
    const hash = s?.eth?.txHash;
    if (hash && /^0x[0-9a-fA-F]{64}$/.test(hash)) return hash as Hex;
    if (s?.txStatus === 'FAILED' || s?.txStatus === 'CANCELLED') throw new GasMaybeSent(SPONSOR_FAILED_TEXT, new Error(s.error?.message || s.txError || 'failed'));
    if (now() >= end) throw new GasMaybeSent(SPONSOR_SLOW_TEXT);
    await sleep(intervalMs);
  }
}

/** The slice of Turnkey's client (the wallet kit's httpClient) a sponsored send uses. */
export type SponsorClient = {
  stampEthSendTransaction(input: Record<string, unknown>): Promise<{ body: string; stamp: { stampHeaderName: string; stampHeaderValue: string }; url: string } | undefined>;
  getActivity(input: { activityId: string; organizationId: string }): Promise<{ activity?: { status?: string; result?: { ethSendTransactionResult?: { sendTransactionStatusId?: string } } } }>;
  getSendTransactionStatus(input: { organizationId: string; sendTransactionStatusId: string }): Promise<SponsorStatus>;
};

export type SponsorRequest = { organizationId: string; chainId: number; from: Address; to: Address; data?: Hex; value?: bigint; coin: string };

const ACTIVITY_DONE = 'ACTIVITY_STATUS_COMPLETED';
const ACTIVITY_ENDED = new Set(['ACTIVITY_STATUS_COMPLETED', 'ACTIVITY_STATUS_FAILED', 'ACTIVITY_STATUS_REJECTED']);

/**
 * A sponsored send through Turnkey's gas station (web sendSponsored): the
 * submit (only a refusal before any work is GasNotSent), the activity polled
 * until it ends, then the transaction status until it has a hash.
 */
export async function sendSponsored(
  client: SponsorClient,
  req: SponsorRequest,
  {
    fetch: doFetch = globalThis.fetch,
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    now = Date.now,
    intervalMs = 700,
    activityTimeoutMs = 60_000,
    hashTimeoutMs = 120_000,
  } = {},
): Promise<Hex> {
  const refused = () => new GasNotSent(sponsorRefusedText(req.coin));
  const unsure = (cause?: unknown) => new GasMaybeSent(SPONSOR_UNSURE_TEXT, cause);

  let stamped: Awaited<ReturnType<SponsorClient['stampEthSendTransaction']>>;
  try {
    stamped = await client.stampEthSendTransaction({
      organizationId: req.organizationId,
      from: req.from,
      caip2: `eip155:${req.chainId}`,
      to: req.to,
      ...(req.value !== undefined ? { value: req.value.toString() } : {}),
      ...(req.data ? { data: req.data } : {}),
      sponsor: true,
    });
  } catch {
    throw refused();
  }
  if (!stamped) throw refused();

  let res: Response;
  try {
    res = await doFetch(stamped.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [stamped.stamp.stampHeaderName]: stamped.stamp.stampHeaderValue },
      body: stamped.body,
    });
  } catch (e) {
    throw unsure(e);
  }
  const answer: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    if (submitRefused(res.status, answer)) throw refused();
    throw unsure(new Error(`${res.status} ${(answer as { message?: string } | null)?.message ?? res.statusText}`));
  }

  type Act = { id?: string; status?: string; result?: { ethSendTransactionResult?: { sendTransactionStatusId?: string } } };
  const first = (answer as { activity?: Act } | null)?.activity;
  if (!first?.id) throw unsure(new Error('no activity in the answer'));
  let activity: Act = first;
  const until = now() + activityTimeoutMs;
  while (!ACTIVITY_ENDED.has(activity.status ?? '')) {
    if (now() >= until) throw unsure(new Error('activity still running'));
    await sleep(intervalMs);
    try {
      const polled = await client.getActivity({ activityId: first.id, organizationId: req.organizationId });
      if (polled.activity) activity = { ...polled.activity, id: first.id };
    } catch (e) {
      if (now() >= until) throw unsure(e);
    }
  }
  if (activity.status !== ACTIVITY_DONE) throw unsure(new Error(String(activity.status)));
  const statusId = activity.result?.ethSendTransactionResult?.sendTransactionStatusId;
  if (!statusId) throw unsure(new Error('no status id'));

  return waitForSponsoredHash(() => client.getSendTransactionStatus({ organizationId: req.organizationId, sendTransactionStatusId: statusId }), {
    sleep,
    now,
    intervalMs,
    timeoutMs: hashTimeoutMs,
  });
}
