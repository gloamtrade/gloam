/**
 * Payments to this account's Gloam address that gloam.trade hasn't saved to
 * the backup yet, read from each network's payment-message board
 * (GloamPayMemo; @gloamtrade/sdk incoming.ts, app/src/lib/autoReceive.ts).
 *
 * A payer posts the payment's code sealed to the payee's address (gloam2t.…).
 * The phone opens each sealed code with the account's receive keys (ECDH P-256,
 * HKDF-SHA256, AES-256-GCM, the SDK's exact format), so only codes sealed to
 * this account count. Then it checks the vault has seen the commitment the
 * board names.
 *
 Anyone who knows the address can post to the board, so a payment found here
 * counts for nothing until the money engine checks that the code's secret and
 * amount really open the commitment the vault holds (receiveOpen.ts). Until
 * then the amount stays hidden and it shows as "Arriving".
 *
 * Read only: eth_getLogs and eth_call. Each network is read from where the
 * last read stopped, the first read a week back (a day on BNB Chain).
 */
import { gcm } from '@noble/ciphers/aes';
import { p256 } from '@noble/curves/p256';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { createPublicClient, fallback, http, type Hex, type PublicClient } from 'viem';

import { MONEY_NETWORKS, type MoneyNetwork } from './config';
import { b64urlDecode } from './names';
import type { BackupIdentity } from './recovery';

const SEALED_PREFIX = 'gloam2t.';
const PACKAGE_PREFIX = 'gloam1.';
const HKDF_INFO = new TextEncoder().encode('gloam-pay-to-tag-v1');

const memoEvent = {
  type: 'event',
  name: 'PaymentMemo',
  inputs: [
    { name: 'paymentCommitment', type: 'bytes32', indexed: true },
    { name: 'memo', type: 'bytes', indexed: false },
  ],
} as const;

const seenAbi = [
  { type: 'function', name: 'commitmentSeen', stateMutability: 'view', inputs: [{ name: 'commitment', type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;

/** The node refusing a span as too wide or too big (the SDK's list, plus BNB Chain public nodes' "invalid parameters"). */
const RANGE_ERROR =
  /invalid parameters|block range|range (is )?too|exceeds? (the )?max|max(imum)? block|only \d+ are allowed|more than \d+ (results|logs)|too many (results|logs)|response size|query timeout|limit exceeded|exceeds limit of \d+|logs matched by query/i;

function utf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  return decodeURIComponent(Array.from(bytes, (b) => `%${b.toString(16).padStart(2, '0')}`).join(''));
}

/** The private scalar d of a receive key (JWK, base64url). */
function scalarOf(jwk: JsonWebKey): Uint8Array | null {
  if (!jwk?.d || jwk.crv !== 'P-256') return null;
  try {
    const d = b64urlDecode(jwk.d);
    return d.length === 32 ? d : null;
  } catch {
    return null;
  }
}

/**
 * Opens a gloam2t. code with one receive key, or null when it was sealed to
 * someone else (or is not a sealed code). Same layout as the SDK's sealer:
 * 2-byte length, the sender's one-time P-256 key (SPKI), a 12-byte IV, then
 * AES-256-GCM with a key from HKDF-SHA256(ECDH x, no salt, "gloam-pay-to-tag-v1").
 */
export function openSealed(sealed: string, jwk: JsonWebKey): string | null {
  const s = sealed.trim();
  if (!s.startsWith(SEALED_PREFIX)) return null;
  const d = scalarOf(jwk);
  if (!d) return null;
  try {
    const raw = b64urlDecode(s.slice(SEALED_PREFIX.length));
    if (raw.length < 2 + 12 + 16) return null;
    const len = (raw[0] << 8) | raw[1];
    if (raw.length < 2 + len + 12 + 1 || len < 65) return null;
    const spki = raw.slice(2, 2 + len);
    const point = spki.slice(spki.length - 65);
    if (point[0] !== 0x04) return null;
    const shared = p256.getSharedSecret(d, point, true).slice(1);
    const key = hkdf(sha256, shared, new Uint8Array(0), HKDF_INFO, 32);
    const iv = raw.slice(2 + len, 2 + len + 12);
    const plain = gcm(key, iv).decrypt(raw.slice(2 + len + 12));
    return utf8(plain).trimEnd();
  } catch {
    return null;
  }
}

export type OpenedPackage = { pool: string; asset: string; amountWei: string; commitment: string; chainId?: number; note?: string; secret?: string };

/**
 * The fields of a gloam1. note package. The secret (`k`) is kept in memory only,
 * to open the payment in the money engine (receiveOpen.ts); it is never shown,
 * logged or sent.
 */
export function readPackage(text: string): OpenedPackage | null {
  const s = text.trim();
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(s.startsWith(PACKAGE_PREFIX) ? utf8(b64urlDecode(s.slice(PACKAGE_PREFIX.length))) : s);
  } catch {
    return null;
  }
  const pack = {
    pool: String(o.pool ?? o.p ?? ''),
    asset: String(o.asset ?? o.a ?? '0x0000000000000000000000000000000000000000'),
    amountWei: String(o.amountWei ?? o.w ?? ''),
    commitment: String(o.commitment ?? o.c ?? ''),
  };
  if (!/^0x[0-9a-fA-F]{40}$/.test(pack.pool) || !/^0x[0-9a-fA-F]{40}$/.test(pack.asset)) return null;
  if (!/^\d{1,39}$/.test(pack.amountWei) || !/^0x[0-9a-fA-F]{1,64}$/.test(pack.commitment)) return null;
  const ch = o.ch ?? o.chainId;
  const note = typeof (o.note ?? o.n) === 'string' ? String(o.note ?? o.n).slice(0, 80) : undefined;
  const secret = String(o.secret ?? o.k ?? '');
  return {
    ...pack,
    ...(typeof ch === 'number' && Number.isSafeInteger(ch) && ch > 0 ? { chainId: ch } : {}),
    ...(note ? { note } : {}),
    ...(/^0x[0-9a-fA-F]{1,64}$/.test(secret) ? { secret } : {}),
  };
}

const sameWord = (a: string, b: string) => {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};

export type Incoming = {
  commitment: Hex;
  network: string;
  chainId: number;
  pool: string;
  asset: string;
  amountWei: string;
  at: number;
  note?: string;
  /** The payment's secret, from the sealed code: memory only, for opening it (receiveOpen.ts). */
  secret?: string;
};

type MemoLog = { args: { paymentCommitment?: Hex; memo?: Hex }; blockNumber: bigint | null };

async function memoLogs(c: PublicClient, board: `0x${string}`, from: bigint, to: bigint, depth = 0): Promise<MemoLog[]> {
  try {
    return (await c.getLogs({ address: board, event: memoEvent, fromBlock: from, toBlock: to })) as unknown as MemoLog[];
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (!RANGE_ERROR.test(text) || to <= from || depth >= 12) throw e;
    const mid = from + (to - from) / 2n;
    return [...(await memoLogs(c, board, from, mid, depth + 1)), ...(await memoLogs(c, board, mid + 1n, to, depth + 1))];
  }
}

function clientFor(net: MoneyNetwork): PublicClient {
  return createPublicClient({ transport: fallback(net.rpc.map((u) => http(u, { timeout: 15_000, retryCount: 1 }))) }) as PublicClient;
}

/** The first block to read: a week back (a day on BNB Chain) from the head, never before the board existed. */
async function startBlock(c: PublicClient, net: MoneyNetwork, head: bigint): Promise<bigint> {
  const board = net.memo!.deployBlock;
  const probe = head > 10_000n ? head - 10_000n : 0n;
  const [a, b] = await Promise.all([c.getBlock({ blockNumber: probe }), c.getBlock({ blockNumber: head })]);
  const secPerBlock = Math.max(0.05, Number(b.timestamp - a.timestamp) / Number(head - probe || 1n));
  const back = BigInt(Math.ceil(net.lookbackSec / secPerBlock));
  const from = head > back ? head - back : 0n;
  return from > board ? from : board;
}

/** Log queries in flight per network. */
const PARALLEL = 4;

/** Where each network's read stopped, so the next read is only the new blocks. In memory, per receive key set. */
const cursors = new Map<string, bigint>();
const found = new Map<string, Incoming[]>();

/**
 * Payments sealed to these receive keys, in the vault, and not in the backup
 * (`known`: the commitments the backup already has). Newest first.
 */
export async function scanIncoming(
  keys: BackupIdentity[],
  known: Set<string>,
  nets: MoneyNetwork[] = MONEY_NETWORKS,
  /** Called once per network with how many blocks were read, or the error (for the selftest). */
  report?: (network: string, blocks: bigint, error: unknown) => void,
): Promise<Incoming[]> {
  const jwks = keys.map((k) => k.privateJwk).filter((k) => scalarOf(k));
  if (!jwks.length) return [];
  const scope = keys.map((k) => k.publicSpkiB64).join('|');
  const out: Incoming[] = [];
  await Promise.all(
    nets.map(async (net) => {
      if (!net.memo) return;
      const slot = `${scope}:${net.chainId}`;
      try {
        const c = clientFor(net);
        const head = await c.getBlockNumber();
        const last = cursors.get(slot);
        // A few blocks again each time, in case the last ones were reorganised away.
        const from = last !== undefined ? (last > 64n ? last - 64n : 0n) : await startBlock(c, net, head);
        const mine = [...(found.get(slot) ?? [])];
        const ranges: [bigint, bigint][] = [];
        for (let start = from; start <= head; start += net.logSpan) ranges.push([start, start + net.logSpan - 1n > head ? head : start + net.logSpan - 1n]);
        // A few ranges at a time: quicker than one by one, gentler on public RPCs than all at once.
        const logs: MemoLog[] = [];
        for (let i = 0; i < ranges.length; i += PARALLEL) {
          const part = await Promise.all(ranges.slice(i, i + PARALLEL).map(([a, b]) => memoLogs(c, net.memo!.address, a, b)));
          logs.push(...part.flat());
        }
        for (const log of logs) {
          const commitment = log.args.paymentCommitment;
          if (!commitment || !log.args.memo || mine.some((m) => sameWord(m.commitment, commitment))) continue;
          let text: string;
          try {
            text = utf8(hexBytes(log.args.memo)).trim();
          } catch {
            continue;
          }
          const opened = jwks.map((j) => openSealed(text, j)).find((x): x is string => x !== null);
          const pack = opened ? readPackage(opened) : null;
          if (!pack || pack.pool.toLowerCase() !== net.pool.toLowerCase()) continue;
          if (pack.chainId !== undefined && pack.chainId !== net.chainId) continue;
          if (!sameWord(pack.commitment, commitment)) continue;
          const seen = await c.readContract({ address: net.pool, abi: seenAbi, functionName: 'commitmentSeen', args: [commitment] });
          if (!seen) continue;
          const block = log.blockNumber !== null ? await c.getBlock({ blockNumber: log.blockNumber }) : null;
          mine.push({
            commitment,
            network: net.name,
            chainId: net.chainId,
            pool: net.pool,
            asset: pack.asset,
            amountWei: pack.amountWei,
            at: block ? Number(block.timestamp) * 1000 : Date.now(),
            ...(pack.note ? { note: pack.note } : {}),
            ...(pack.secret ? { secret: pack.secret } : {}),
          });
        }
        cursors.set(slot, head);
        found.set(slot, mine);
        report?.(net.name, head - from + 1n, null);
      } catch (e) {
        // A network that can't be read this time keeps what it showed before.
        report?.(net.name, 0n, e);
      }
      for (const m of found.get(slot) ?? []) if (![...known].some((k) => sameWord(k, m.commitment))) out.push(m);
    }),
  );
  return out.sort((a, b) => b.at - a.at);
}

function hexBytes(h: Hex): Uint8Array {
  const s = h.startsWith('0x') ? h.slice(2) : h;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Forget every cursor and finding (sign out). */
export function resetIncoming() {
  cursors.clear();
  found.clear();
}
