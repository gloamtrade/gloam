/**
 * What a scanned code holds. Payment codes come in a few shapes: Gloam's own
 * links (a request to pay, a claim link), a Gloam address or @name, and the
 * URIs other wallets and exchanges print (EIP-681 "ethereum:", "solana:").
 * This only sorts them; the flow that receives the text still checks it.
 */
import { isAddress } from 'viem';

export type Scanned =
  /** gloam.trade/r#...: someone asking to be paid. */
  | { kind: 'request'; text: string }
  /** gloam.trade/c#...: money someone sent as a link. */
  | { kind: 'claim'; text: string }
  /** Someone to pay: a Gloam address, an @name, or a wallet address. */
  | { kind: 'to'; text: string; chainId?: number }
  | { kind: 'unknown'; text: string };

const SOLANA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** EIP-681: ethereum:[pay-]<target>[@chainId][/function][?params]. A token transfer names the payee in ?address=. */
function fromEthereumUri(t: string): Scanned | null {
  const m = /^ethereum:(?:pay-)?(0x[0-9a-fA-F]{40})(?:@(\d+))?(?:\/([A-Za-z]\w*))?(?:\?(.*))?$/.exec(t);
  if (!m) return null;
  const [, target, chain, fn, query] = m;
  const params = new URLSearchParams(query ?? '');
  const to = fn === 'transfer' ? params.get('address') : target;
  if (!to || !isAddress(to, { strict: false })) return null;
  return { kind: 'to', text: to, ...(chain ? { chainId: Number(chain) } : {}) };
}

export function readScanned(raw: string): Scanned {
  const t = raw.trim();
  if (/gloam\.trade\/r(#|%23)[0-9A-Za-z]{8,}/i.test(t)) return { kind: 'request', text: t };
  if (/gloam\.trade\/c(#|%23)/i.test(t) || /(^|[#&?])claim=/i.test(t) || /^gloam1[=:]/i.test(t)) return { kind: 'claim', text: t };
  if (/^ethereum:/i.test(t)) return fromEthereumUri(t) ?? { kind: 'unknown', text: t };
  if (/^solana:/i.test(t)) {
    const a = t.slice('solana:'.length).split('?')[0];
    return SOLANA.test(a) ? { kind: 'to', text: a } : { kind: 'unknown', text: t };
  }
  // gloamr1.<base64url>, the way the app and gloam.trade print a Gloam address.
  if (/^gloamr1[.0-9A-Za-z_-]{20,}$/.test(t)) return { kind: 'to', text: t };
  if (/^@[a-z0-9_]{3,20}$/i.test(t)) return { kind: 'to', text: t.toLowerCase() };
  if (isAddress(t, { strict: false })) return { kind: 'to', text: t };
  if (SOLANA.test(t)) return { kind: 'to', text: t };
  return { kind: 'unknown', text: t };
}
