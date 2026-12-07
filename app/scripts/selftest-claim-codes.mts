/**
 * Self-test: reading a payment code out of whatever was pasted (lib/notePackage).
 *
 *  - the whole claim link, the dot written %2E, a code inside a message
 *  - a code an email or chat broke over lines or with a space
 *  - a cut-off code followed by other words is refused, never misread
 *  - a code is claimed only on its own network, though both mainnet vaults share an address
 *  - an amount the circuits cannot hold (2^128 or more, amount + p) is refused
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-claim-codes.mts
 */
import assert from "node:assert/strict";
import { buildNotePackage, decodeNotePackage, encodeNotePackage, encodeNotePackageEncrypted, paymentCodeIn } from "../src/lib/notePackage";
import { appClaimPath, claimLinkFor, codeFromHash, longClaimLinkFor } from "../src/lib/claimLink";
import { isClaimLink } from "../src/lib/funnel";
import { getNetwork } from "../src/lib/networks";
import { mainnetPool } from "../src/lib/mainnet";
import { claimNetworkProblem } from "../src/lib/paymentRequest";

const pack = buildNotePackage({
  pool: "0x39e28cde55cab798874746ac52cb4b5cc99a0194",
  asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  amountWei: "5000000",
  secret: `0x${"12".repeat(31)}`,
  // a commitment below the field prime, as every real one is
  commitment: `0x${"24".repeat(32)}`,
  note: "Salary",
} as Parameters<typeof buildNotePackage>[0]);
const code = encodeNotePackage(pack);

const reads: [string, string][] = [
  ["the code", code],
  ["the whole link, dot as %2E", `https://www.gloam.trade/claim?net=robinhood-mainnet#claim=${code.replace(".", "%2E")}`],
  ["inside a message", `Here is your pay ${code} thanks`],
  ["broken over a line", `${code.slice(0, 40)}\n${code.slice(40)}`],
  ["broken twice, then a word", `${code.slice(0, 30)}\r\n${code.slice(30, 70)} \n${code.slice(70)}\nThanks!`],
  ["a space inside", `${code.slice(0, 50)} ${code.slice(50)}`],
];
let n = 0;
for (const [label, text] of reads) {
  const got = await decodeNotePackage(text);
  assert.equal(got.secret, pack.secret, label);
  assert.equal(got.amountWei, pack.amountWei, label);
  n++;
}
await assert.rejects(decodeNotePackage(`${code.slice(0, 40)}\nHello there`), "a cut-off code is refused");
n++;

// Links carry only letters, digits and "=" after "#claim=": WhatsApp ended
// links at a ".", a "%2E" and a "-" there.
const link = claimLinkFor(code, "robinhood-mainnet");
const frag = link.slice(link.indexOf("#"));
assert.match(frag, /^#claim=gloam1=[A-Za-z0-9=]+$/, "the link's code is letters, digits and =");
assert.equal(codeFromHash(frag), code, "the link reads back as the code");
assert.ok(isClaimLink(codeFromHash(frag)!) && isClaimLink(frag.slice(7)), "both spellings count as claim links");
assert.equal((await decodeNotePackage(link)).secret, pack.secret, "the whole new link claims");
assert.equal((await decodeNotePackage(frag.slice(7))).secret, pack.secret, "the link's code alone claims");
assert.ok(appClaimPath(code, "robinhood-mainnet").includes("#claim=gloam1="));
n += 6;

// A body with "-", "_" and "." (locked and sealed codes have them) comes back exactly.
for (const odd of ["gloam1e.ab-cd_efQ", "gloam2t.x_y-z.w9", "gloam1.-_.-_"]) {
  const f = claimLinkFor(odd, "tempo-mainnet");
  const h = f.slice(f.indexOf("#"));
  assert.match(h, /^#claim=gloam(1e|2t|1)=[A-Za-z0-9=]+$/, `${odd} links with letters, digits and = only`);
  assert.equal(codeFromHash(h), odd, `${odd} reads back`);
  assert.equal(paymentCodeIn(f), odd, `${odd} reads back from the pasted link`);
  n += 3;
}

// Links sent with a hyphen after the prefix (for a few hours on 22 Oct) still read,
// and so does the text WhatsApp left when it cut one at the hyphen.
const dashLink = `https://www.gloam.trade/claim?net=robinhood-mainnet#claim=${code.replace(".", "-")}`;
assert.equal(codeFromHash(dashLink.slice(dashLink.indexOf("#"))), code);
assert.equal((await decodeNotePackage(dashLink)).secret, pack.secret);
const dashLeft = code.replace(/^gloam1\./, "-");
assert.equal(paymentCodeIn(dashLeft), code, "the text WhatsApp left after a hyphen reads as the code");
assert.equal((await decodeNotePackage(`https://www.gloam.trade/claim?net=robinhood-mainnet#claim=gloam1\n${dashLeft}`)).secret, pack.secret);
n += 4;

// Links sent before this keep working: the dot, and the dot written %2E.
const oldPct = `https://www.gloam.trade/claim?net=robinhood-mainnet#claim=${code.replace(".", "%2E")}`;
assert.equal(codeFromHash(oldPct.slice(oldPct.indexOf("#"))), code);
assert.equal((await decodeNotePackage(oldPct)).secret, pack.secret);
assert.equal((await decodeNotePackage(`https://www.gloam.trade/claim#claim=${code}`)).secret, pack.secret);
n += 3;

// WhatsApp cut the link at "gloam1" and left the rest as text starting "%2E".
const leftover = code.replace(/^gloam1\./, "%2E");
assert.equal(paymentCodeIn(leftover), code, "the text WhatsApp left over reads as the code");
assert.equal((await decodeNotePackage(leftover)).secret, pack.secret, "and claims");
const whole = `https://www.gloam.trade/claim?net=robinhood-mainnet#claim=gloam1\n${leftover}`;
assert.equal((await decodeNotePackage(whole)).secret, pack.secret, "the whole cut message pasted back claims");
n += 3;
// The network check: same vault address on every mainnet, so the asset decides.
{
  const rh = getNetwork("robinhood-mainnet");
  const tempo = getNetwork("tempo-mainnet");
  const rhTest = getNetwork("robinhood");
  assert.equal(rh.pool?.toLowerCase(), tempo.pool?.toLowerCase(), "both mainnet vaults share an address");
  const read = await decodeNotePackage(code);
  assert.equal(claimNetworkProblem(rh, read), null, "a USDG code claims on Robinhood Chain");
  assert.match(claimNetworkProblem(tempo, read) ?? "", /different network/, "and not on Tempo");
  assert.match(claimNetworkProblem(rhTest, read) ?? "", /different vault/, "nor on the testnet vault");
  const tempoPack = { pool: tempo.pool!, asset: "0x20c000000000000000000000b9537d11c60e8b50" };
  assert.equal(claimNetworkProblem(tempo, tempoPack), null, "a USDC.e code claims on Tempo");
  assert.match(claimNetworkProblem(rh, tempoPack) ?? "", /different network/, "and not on Robinhood Chain");
  assert.match(claimNetworkProblem(tempo, { asset: read.asset }) ?? "", /different network/, "a code naming no vault");
  assert.equal(claimNetworkProblem(rh, { asset: read.asset.toUpperCase().replace("0X", "0x") }), null, "any case");
  n += 8;
}
// Poseidon reads the amount mod p, so 5000000 + p opens the same note as 5000000.
// Only amounts the circuits hold (below 2^128) read, in every form a code comes in.
const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const LIMIT = 1n << 128n;
const legacyJson = (w: string) => JSON.stringify({ v: 1, type: "gloam-private-note", scheme: "poseidon", pool: pack.pool, asset: pack.asset, amountWei: w, secret: pack.secret, commitment: pack.commitment });
for (const w of [(5_000_000n + P).toString(), LIMIT.toString(), "0x10", "-1"]) {
  await assert.rejects(decodeNotePackage(encodeNotePackage({ ...pack, amountWei: w })), `a plain code with amount ${w.slice(0, 12)} is refused`);
  await assert.rejects(decodeNotePackage(legacyJson(w)), `an old JSON package with amount ${w.slice(0, 12)} is refused`);
  n += 2;
}
await assert.rejects(decodeNotePackage(await encodeNotePackageEncrypted({ ...pack, amountWei: (5_000_000n + P).toString() }, "pass phrase"), "pass phrase"), "a locked code with amount + p is refused");
// The other fields as the SDK reads them (noteFieldProblem): a secret that is no number,
// or secret + p, commitment + p, or an asset that is no address, never reads as a payment.
const hex = (v: bigint) => `0x${v.toString(16)}` as `0x${string}`;
const broken: [string, Partial<typeof pack>][] = [
  ["a secret that is no number", { secret: "zz" as `0x${string}` }],
  ["a secret in decimal", { secret: "1e5" as `0x${string}` }],
  ["secret + p", { secret: hex(BigInt(pack.secret) + P) }],
  ["commitment + p", { commitment: hex(BigInt(pack.commitment) + P) }],
  ["an asset that is no address", { asset: "0x1234" as `0x${string}` }],
];
for (const [label, change] of broken) {
  await assert.rejects(decodeNotePackage(encodeNotePackage({ ...pack, ...change })), `a plain code with ${label} is refused`);
  await assert.rejects(decodeNotePackage(await encodeNotePackageEncrypted({ ...pack, ...change }, "pass phrase"), "pass phrase"), `a locked code with ${label} is refused`);
  n += 2;
}
{
  // an older code that left the commitment out still reads (the claim works it out again)
  const noCommitment = `gloam1.${Buffer.from(JSON.stringify({ v: 1, t: "gloam-private-note", s: "poseidon", p: pack.pool, a: pack.asset, w: pack.amountWei, k: pack.secret })).toString("base64url")}`;
  assert.equal((await decodeNotePackage(noCommitment)).secret, pack.secret, "a code with no commitment still reads");
  n++;
}
const top = (LIMIT - 1n).toString();
assert.equal((await decodeNotePackage(encodeNotePackage({ ...pack, amountWei: top }))).amountWei, top, "the largest amount the circuits hold still reads");
assert.equal((await decodeNotePackage(await encodeNotePackageEncrypted(pack, "pass phrase"), "pass phrase")).amountWei, pack.amountWei, "a locked code still reads");
n += 3;
// A new code names its chain, so ETH on Base Sepolia, Base and Ethereum (one vault address,
// one 0x0 asset) can never be claimed on the wrong one; an older code works as before.
{
  const ETH = "0x0000000000000000000000000000000000000000" as const;
  const base = getNetwork("base");
  const ethPack = { ...pack, pool: base.pool!, asset: ETH };
  const named = buildNotePackage({ ...ethPack, chainId: 84532 });
  assert.equal(named.chainId, 84532);
  const plainCode = encodeNotePackage(named);
  assert.equal((await decodeNotePackage(plainCode)).chainId, 84532, "a plain code keeps its chain");
  assert.equal((await decodeNotePackage(await encodeNotePackageEncrypted(named, "pass phrase"), "pass phrase")).chainId, 84532, "so does a locked one");
  assert.equal((await decodeNotePackage(codeFromHash(`#claim=${longClaimLinkFor(plainCode, "base").split("#claim=")[1]}`)!)).chainId, 84532, "and a link's");
  // the chain goes last but for the note, so a code with no chain is byte for byte the old one
  assert.equal(encodeNotePackage(buildNotePackage(ethPack)), encodeNotePackage({ ...named, chainId: undefined }));
  assert.equal(claimNetworkProblem({ key: "base", pool: base.pool }, { ...ethPack, chainId: 84532 }), null, "claims on its own chain");
  // the same vault and asset, another chain: refused by name (Base mainnet, Ethereum, Robinhood Chain)
  assert.match(claimNetworkProblem({ key: "base", pool: base.pool }, { ...ethPack, chainId: 4663 }) ?? "", /This payment is on Robinhood Chain\. Switch/);
  // Ethereum by name once its vault is in; a chain Gloam never runs on (Polygon) is named as such
  assert.match(claimNetworkProblem({ key: "base", pool: base.pool }, { ...ethPack, chainId: 1 }) ?? "", mainnetPool(1) ? /This payment is on Ethereum\. Switch/ : /network Gloam does not run on/);
  assert.match(claimNetworkProblem({ key: "base", pool: base.pool }, { ...ethPack, chainId: 137 }) ?? "", /network Gloam does not run on/);
  assert.match(claimNetworkProblem({ key: "robinhood-mainnet", pool: base.pool }, { ...ethPack, chainId: 84532 }) ?? "", /on Base testnet/);
  // an older ETH code with no chain is matched on vault and asset, as before
  assert.equal(claimNetworkProblem({ key: "base", pool: base.pool }, ethPack), null);
  n += 10;
}

console.log(`${n} claim-code checks passed`);
