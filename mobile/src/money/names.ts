/**
 * The account's @name, read from the Gloam names registry on Robinhood Chain
 * (contracts/src/GloamNames.sol, app/src/lib/gloamNames.ts).
 *
 * The registry points a name at the P-256 key inside a Gloam address. It has
 * no reverse lookup, so the phone lists every name ever registered (one log
 * query per 9M blocks), keeps the ones whose latest key is this account's,
 * and asks the registry for each to be sure it still points here and has not
 * lapsed past its grace period. Blocked names are never shown, as on the web.
 *
 * Read only: eth_getLogs and eth_call.
 */
import { createPublicClient, fallback, http, parseAbiItem, type Hex, type PublicClient } from 'viem';

/** The registry on Robinhood Chain mainnet (deployed 21 Nov 2026, block 119798738). */
export const NAMES_ADDRESS = '0x62c435CE6886fa91e3b0e91500c6dC9219723457' as const;
export const NAMES_DEPLOY_BLOCK = 119_798_738n;
const RH_RPC = ['https://rpc.mainnet.chain.robinhood.com'];
/** Robinhood Chain answers up to 10M blocks per log query with one address and one topic. */
const SPAN = 9_000_000n;

const registered = parseAbiItem(
  'event NameRegistered(bytes32 indexed node, string name, address indexed holder, bytes32 keyX, bytes32 keyY, uint64 expires, uint256 paid)',
);
const keyChanged = parseAbiItem('event KeyChanged(bytes32 indexed node, bytes32 keyX, bytes32 keyY)');
const resolveAbi = [
  {
    type: 'function',
    name: 'resolve',
    stateMutability: 'view',
    inputs: [{ name: 'name', type: 'string' }],
    outputs: [
      { name: 'holder', type: 'address' },
      { name: 'keyX', type: 'bytes32' },
      { name: 'keyY', type: 'bytes32' },
      { name: 'expires', type: 'uint64' },
    ],
  },
] as const;

const ZERO = '0x0000000000000000000000000000000000000000';
const NAME_RE = /^[a-z0-9_]{3,20}$/;

// ---------------------------------------------------------------- tag <-> point

/** DER header of a P-256 public key (SPKI), then 0x04 for an uncompressed point (app/src/lib/receiveTag.ts). */
const P256_SPKI_HEAD = [
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
  0x42, 0x00, 0x04,
];

export function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const hex32 = (b: Uint8Array): Hex => `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;

/** The point (x, y) inside a Gloam address, as the registry stores it. Null when it is not a whole address. */
export function tagPoint(tag: string): { x: Hex; y: Hex } | null {
  const t = tag.trim();
  if (!t.startsWith('gloamr1.')) return null;
  let bytes: Uint8Array;
  try {
    bytes = b64urlDecode(t.slice('gloamr1.'.length));
  } catch {
    return null;
  }
  if (bytes.length !== 91 || !P256_SPKI_HEAD.every((b, i) => bytes[i] === b)) return null;
  const xy = bytes.subarray(P256_SPKI_HEAD.length);
  return { x: hex32(xy.subarray(0, 32)), y: hex32(xy.subarray(32)) };
}

const b64urlEncode = (bytes: Uint8Array): string => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** The Gloam address for a registry key (app/src/lib/receiveTag.ts receiveTagFromPoint). Null for anything that isn't two 32-byte words. */
export function tagFromPoint(x: string, y: string): string | null {
  const word = /^0x[0-9a-fA-F]{64}$/;
  if (!word.test(x) || !word.test(y)) return null;
  const bytes = new Uint8Array(P256_SPKI_HEAD.length + 64);
  bytes.set(P256_SPKI_HEAD);
  for (let i = 0; i < 32; i++) {
    bytes[P256_SPKI_HEAD.length + i] = parseInt(x.slice(2 + i * 2, 4 + i * 2), 16);
    bytes[P256_SPKI_HEAD.length + 32 + i] = parseInt(y.slice(2 + i * 2, 4 + i * 2), 16);
  }
  const tag = `gloamr1.${b64urlEncode(bytes)}`;
  return tagPoint(tag) ? tag : null;
}

// ---------------------------------------------------------------- blocked names (app/src/lib/gloamNames.ts)

const BLOCKED_NAMES = new Set([
  'glim', 'glimbot',
  'support', 'help', 'helpdesk', 'team', 'admin', 'administrator', 'official', 'security',
  'mod', 'mods', 'moderator', 'staff', 'dev', 'devs', 'developer', 'developers',
  'founder', 'cofounder', 'ceo', 'cto', 'treasury', 'owner', 'root', 'system',
  'airdrop', 'airdrops', 'claim', 'claims', 'reward', 'rewards', 'refund', 'refunds', 'giveaway',
  'verify', 'verified', 'verification', 'wallet', 'recovery', 'service',
  'customercare', 'customerservice', 'info', 'contact',
  'robinhood', 'tempo', 'base', 'ethereum', 'eth', 'bnb', 'binance', 'coinbase',
  'metamask', 'okx', 'relay', 'safe', 'elysium', 'kinetiq',
  'usdg', 'usdc', 'usdt', 'tether', 'circle', 'helpcenter', 'helpcentre',
]);
const BLOCKED_INSIDE = [
  'support', 'official', 'moderator', 'helpdesk', 'airdrop', 'refund', 'giveaway',
  'security', 'recovery', 'treasury', 'verify', 'verification', 'customercare',
];
const BLOCKED_EDGES = ['admin', 'robinhood', 'binance', 'coinbase', 'metamask', 'okx', 'kinetiq', 'elysium', 'tether'];
const BLOCKED_PARTS = new Set([
  ...BLOCKED_EDGES, 'support', 'help', 'helpdesk', 'official', 'mod', 'mods', 'moderator', 'staff',
  'security', 'verify', 'verified', 'refund', 'airdrop', 'recovery', 'treasury',
]);
const collapse = (s: string) => s.replace(/(.)\1+/g, '$1');
const BLOCKED_COLLAPSED = new Set([...BLOCKED_NAMES].filter((w) => w.length >= 5).map(collapse));
const BLOCKED_INSIDE_COLLAPSED = BLOCKED_INSIDE.map(collapse);
const LOOKALIKE: Record<string, string> = { '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g' };

export function isBlockedName(name: string): boolean {
  const parts = name.toLowerCase().split('_').filter(Boolean);
  if (parts.length > 1 && parts.some((p) => BLOCKED_PARTS.has(p.replace(/\d/g, (d) => LOOKALIKE[d] ?? d)))) return true;
  const plain = name.toLowerCase().replace(/_/g, '');
  const digits = [plain, plain.replace(/\d+$/, ''), plain.replace(/\d/g, (d) => LOOKALIKE[d] ?? d), plain.replace(/\d/g, (d) => (d === '1' ? 'i' : (LOOKALIKE[d] ?? d)))];
  const forms = digits.flatMap((f) => {
    const letters = f.replace(/rn/g, 'm').replace(/vv/g, 'w');
    return [f, letters, letters.replace(/l/g, 'i')];
  });
  return forms.some((f) => {
    const c = collapse(f);
    return (
      c.includes('gloam') ||
      BLOCKED_NAMES.has(f) ||
      BLOCKED_COLLAPSED.has(c) ||
      BLOCKED_INSIDE_COLLAPSED.some((w) => c.includes(w)) ||
      BLOCKED_EDGES.some((w) => f.startsWith(w) || f.endsWith(w))
    );
  });
}

// ---------------------------------------------------------------- lookup

/** Grace after expiry: the name still pays its holder (GRACE_PERIOD in the registry). */
const GRACE_SECONDS = 30 * 24 * 60 * 60;

export function namesClient(): PublicClient {
  return createPublicClient({ transport: fallback(RH_RPC.map((u) => http(u, { timeout: 20_000, retryCount: 1 }))) }) as PublicClient;
}

type Candidate = { name: string; node: Hex; x: Hex; y: Hex; order: number };

/**
 * Every name whose latest key on record is (x, y): from NameRegistered, then
 * any later KeyChanged for the same name. Pure, so it is tested on its own.
 */
export function namesPointingAt(
  point: { x: Hex; y: Hex },
  regs: { node: Hex; name: string; x: Hex; y: Hex; order: number }[],
  changes: { node: Hex; x: Hex; y: Hex; order: number }[],
): string[] {
  const latest = new Map<string, Candidate>();
  for (const r of regs) {
    const cur = latest.get(r.node);
    if (!cur || r.order > cur.order) latest.set(r.node, { ...r });
  }
  for (const c of changes) {
    const cur = latest.get(c.node);
    if (cur && c.order > cur.order) latest.set(c.node, { ...cur, x: c.x, y: c.y, order: c.order });
  }
  const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return [...latest.values()]
    .filter((c) => eq(c.x, point.x) && eq(c.y, point.y) && NAME_RE.test(c.name) && !isBlockedName(c.name))
    .sort((a, b) => b.order - a.order)
    .map((c) => c.name);
}

const order = (block: bigint | null, index: number | null) => Number(block ?? 0n) * 100_000 + (index ?? 0);

/** The account's name, or null when the registry has none pointing at this Gloam address. Throws when the chain can't be read. */
export async function findMyName(tag: string, client: PublicClient = namesClient(), nowSeconds = Date.now() / 1000): Promise<string | null> {
  const point = tagPoint(tag);
  if (!point) return null;
  const head = await client.getBlockNumber();
  const regs: { node: Hex; name: string; x: Hex; y: Hex; order: number }[] = [];
  const changes: { node: Hex; x: Hex; y: Hex; order: number }[] = [];
  for (let from = NAMES_DEPLOY_BLOCK; from <= head; from += SPAN) {
    const to = from + SPAN - 1n > head ? head : from + SPAN - 1n;
    const [r, k] = await Promise.all([
      client.getLogs({ address: NAMES_ADDRESS, event: registered, fromBlock: from, toBlock: to }),
      client.getLogs({ address: NAMES_ADDRESS, event: keyChanged, fromBlock: from, toBlock: to }),
    ]);
    for (const l of r) {
      if (!l.args.node || !l.args.name || !l.args.keyX || !l.args.keyY) continue;
      regs.push({ node: l.args.node, name: l.args.name, x: l.args.keyX, y: l.args.keyY, order: order(l.blockNumber, l.logIndex) });
    }
    for (const l of k) {
      if (!l.args.node || !l.args.keyX || !l.args.keyY) continue;
      changes.push({ node: l.args.node, x: l.args.keyX, y: l.args.keyY, order: order(l.blockNumber, l.logIndex) });
    }
  }
  // The newest first; the registry has the last word on each.
  for (const name of namesPointingAt(point, regs, changes)) {
    const [holder, x, y, expires] = await client.readContract({ address: NAMES_ADDRESS, abi: resolveAbi, functionName: 'resolve', args: [name] });
    if (holder === ZERO) continue;
    if (x.toLowerCase() !== point.x.toLowerCase() || y.toLowerCase() !== point.y.toLowerCase()) continue;
    if (nowSeconds > Number(expires) + GRACE_SECONDS) continue;
    return name;
  }
  return null;
}

/** A name's record in the registry, as Pay reads it (app/src/lib/gloamNames.ts lookupNameRecord). */
export type NameRecord = { name: string; tag: string; holder: string; expires: number };

/** The name a Pay "To" field holds: "@" then a valid name, any case. Null for anything else (web nameFromPayInput). */
export function nameFromPayInput(input: string): string | null {
  const text = input.trim();
  if (!text.startsWith('@')) return null;
  const name = text.slice(1).toLowerCase();
  return NAME_RE.test(name) ? name : null;
}

/**
 * The record for `name`: null when nobody holds it, the name is blocked, or its
 * key does not make a whole Gloam address; "failed" when the registry could not
 * be read, which says nothing about the name. Never throws. Read right before a
 * payment is sealed, so it pays whoever holds the name now.
 */
export async function lookupName(name: string, client: PublicClient = namesClient()): Promise<NameRecord | null | 'failed'> {
  if (!NAME_RE.test(name) || isBlockedName(name)) return null;
  let raw: readonly [string, Hex, Hex, bigint];
  try {
    raw = (await client.readContract({ address: NAMES_ADDRESS, abi: resolveAbi, functionName: 'resolve', args: [name] })) as readonly [string, Hex, Hex, bigint];
  } catch {
    return 'failed';
  }
  const [holder, x, y, expires] = raw;
  if (!/^0x[0-9a-fA-F]{40}$/.test(holder) || holder.toLowerCase() === ZERO) return null;
  const tag = tagFromPoint(x, y);
  if (!tag) return null;
  return { name, tag, holder, expires: Number(expires) };
}
