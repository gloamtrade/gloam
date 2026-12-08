/**
 * Self-test: claim links on Starknet (lib/starknetPrivacy/claimLink, claim,
 * sentLinks, and the link rows of lib/starknetPrivacy/payroll).
 *
 *  - the link: its body round-trips, a cut, mistyped or other-version link is
 *    refused, the fragment is letters, digits and "=" only, and no EVM or
 *    Solana reader takes it (or it theirs);
 *  - locked with a phrase (lib/claimLock, version 2): round trips to the same
 *    claim, with or without the phrase's capitals and spaces; a wrong phrase
 *    fails cleanly; a changed character, a cut, or a changed head or seal (its
 *    check redone) never opens another account; 80 characters of letters and
 *    digits that the reader from before (version 1 only) refuses; the link
 *    step locks it before it is kept, and Sent links keep the secret (Take
 *    back needs no phrase) and share the locked link;
 *  - the one-time account: the same secret always gives the same account,
 *    and another secret another;
 *  - claiming: nothing in it (claimed, taken back, not paid yet), less than the
 *    fee, a claim, a claim whose answer was lost after it landed (said, never
 *    moved twice), a failure with the money still there;
 *  - payroll rows with no account: paid by link when links are on, refused
 *    otherwise; the estimate adds a proof per link and Gloam's fee twice; the
 *    engine keeps a link before anything is sent for it, opens it before the
 *    proof, reuses the same link on resume, pauses when it can't keep one,
 *    and marks links paid; the results file carries a paid link's URL;
 *  - the sent links store: sealed, a link not used is never dropped.
 *
 * No network. Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-starknet-claim-links.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { fileURLToPath } from "node:url";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_STARKNET_ENABLED = "1";
env.NEXT_PUBLIC_STARKNET_NETWORK = "devnet";

const L = await import("../src/lib/starknetPrivacy/claimLink");
const C = await import("../src/lib/starknetPrivacy/claim");
const P = await import("../src/lib/starknetPrivacy/payroll");
const S = await import("../src/lib/starknetPrivacy/payrollStore");
const SL = await import("../src/lib/starknetPrivacy/sentLinks");
const { keysFromSeed } = await import("../src/lib/starknetPrivacy/account");
const { codeFromHash, shortCodeFromHash } = await import("../src/lib/claimLink");
const Sol = await import("../src/lib/solanaRings/claimLink");
type PayrollRun = import("../src/lib/starknetPrivacy/payroll").PayrollRun;

let checks = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  checks++;
};
const eq = <T,>(a: T, b: T, msg: string) => {
  assert.deepEqual(a, b, msg);
  checks++;
};

const USDC = { symbol: "USDC", decimals: 6 };
const ONE = 1_000_000n;
const OWNER = "0x68b843b246348a56c37e5b4f485ae3cc0df3d6f6ab80f8d89406a70780ee656";
const secret = Uint8Array.from({ length: 16 }, (_, i) => (i * 37 + 11) % 256);

// ------------------------------------------------------------------ the link

{
  const claim = { network: "mainnet" as const, token: 0, amount: 250n * ONE, secret };
  const body = L.claimBody(claim);
  ok(/^[1-9A-HJ-NP-Za-km-z]{38,44}$/.test(body), `the body is base58, about 42 letters and digits (${body.length})`);
  eq(L.readClaimBody(body), claim, "it reads back");
  const url = L.claimLinkUrl(claim, "https://www.gloam.trade");
  eq(url, `https://www.gloam.trade/c#sn=${body}`, "the link is /c#sn=<body>");
  ok(/^#[A-Za-z0-9=]+$/.test(new URL(url).hash), "its fragment is letters, digits and = only");
  eq(L.claimFromHash(`#sn=${body}`), claim, "read from the fragment");
  eq(L.claimFromHash(`Here you go: ${url} enjoy`), claim, "read from a pasted message");
  ok(L.isStarknetClaimHash(`#sn=${body}`) && !L.isStarknetClaimHash(`#sol=${body}`) && !L.isStarknetClaimHash("#claim=gloam1=abc"), "only a #sn= fragment is a Starknet claim");
  eq(L.appClaimPathFor(body), `/app/vault?tab=move&mode=receive#sn=${body}`, "the app opens it on Receive, with no ?net= (an EVM network's)");

  // never another chain's
  eq(codeFromHash(`#sn=${body}`), null, "EVM's claim reader takes none of it");
  eq(shortCodeFromHash(`#sn=${body}`), null, "nor EVM's short-link reader");
  eq([Sol.solanaLinkKind(`#sn=${body}`), Sol.claimBodyFromHash(`#sn=${body}`)], [null, null], "nor Solana's (#sol=, #solreq=)");
  eq(L.claimFromHash(`#sol=${body}`), null, "and a Solana link is never read as a Starknet one");

  const cut = body.slice(0, -3);
  eq(L.readClaimBody(cut), null, "a cut link is refused");
  const swapped = body.slice(0, 10) + (body[10] === "a" ? "b" : "a") + body.slice(11);
  eq(L.readClaimBody(swapped), null, "a mistyped link is refused (its check)");
  eq(L.readClaimBody("0OIl"), null, "letters base58 doesn't use are refused");
  const raw = L.unbase58(body)!;
  raw[0] = 2;
  eq(L.readClaimBody(L.base58(raw)), null, "another version is refused");
  for (const network of ["mainnet", "sepolia", "devnet"] as const) eq(L.readClaimBody(L.claimBody({ ...claim, network }))?.network, network, `the network rides in it: ${network}`);
  eq(L.readClaimBody(L.claimBody({ ...claim, amount: 0n }))?.amount, 0n, "an amount of zero reads (shown as is)");
  assert.throws(() => L.claimBody({ ...claim, amount: 1n << 64n }));
  assert.throws(() => L.claimBody({ ...claim, secret: new Uint8Array(15) }));
  checks += 2;
  eq(L.unbase58(L.base58(Uint8Array.of(0, 0, 7))), Uint8Array.of(0, 0, 7), "leading zero bytes survive base58");
  eq(L.bytesOf(L.hexOf(secret)), secret, "hex round trip");
  ok(L.newClaimSecret().length === 16 && L.hexOf(L.newClaimSecret()) !== L.hexOf(L.newClaimSecret()), "new secrets are 16 random bytes");
}

// ------------------------------------------------------------------ locked with a phrase

{
  const { LOCK_SCRYPT, lockPhrase } = await import("../src/lib/claimLock");
  const PHRASE = "Coffee Tuesday";
  const claim = { network: "mainnet" as const, token: 0, amount: 250n * ONE, secret };
  const open = L.claimBody(claim);
  const locked = await L.lockClaimBody(claim, PHRASE);
  const fnv = (bytes: Uint8Array) => {
    let h = 0x811c9dc5;
    for (const x of bytes) {
      h ^= x;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return Uint8Array.of(h & 255, (h >>> 8) & 255, (h >>> 16) & 255, h >>> 24);
  };
  const reseal = (b: Uint8Array) => L.base58(Uint8Array.from([...b.slice(0, -4), ...fnv(b.slice(0, -4))]));

  // its shape
  eq(locked.length, 80, "a locked body is 80 characters");
  let lengthsOk = true;
  for (const network of ["mainnet", "sepolia", "devnet"] as const)
    for (const amount of [0n, 1n, (1n << 64n) - 1n]) if ((await L.lockClaimBody({ ...claim, network, amount }, "x")).length !== 80) lengthsOk = false;
  ok(lengthsOk, "80 characters for any network and amount");
  const url = L.lockedLinkUrl(locked, "https://www.gloam.trade");
  eq(url, `https://www.gloam.trade/c#sn=${locked}`, "the link is /c#sn=<body>");
  ok(/^#[A-Za-z0-9=]+$/.test(new URL(url).hash), "its fragment is letters, digits and = only");
  ok(L.isStarknetClaimHash(`#sn=${locked}`), "the claim page opens it as a Starknet link");
  const lb = L.unbase58(locked)!;
  eq([lb.length, lb[0]], [59, 2], "59 bytes, version 2");
  eq([...fnv(lb.subarray(0, 55))], [...lb.subarray(55)], "its last four bytes are FNV-1a over the rest");
  ok(!Buffer.from(lb).includes(Buffer.from(secret)), "the secret is not in it in the clear");

  // the reader from before (version 1 only) reads nothing from it; this one reads what it shows
  eq([L.readClaimBody(locked), L.claimFromHash(`#sn=${locked}`)], [null, null], "the version 1 reader, as apps from before run it, refuses it (\"cut short or mistyped\")");
  const r = L.readLockedBody(locked)!;
  eq([r.network, r.token, r.amount, r.body, "secret" in r], ["mainnet", 0, 250n * ONE, locked, false], "it shows network, token and amount, and no secret");
  eq(L.linkFromHash(`#sn=${locked}`), { locked: r }, "a fragment: a locked link");
  eq(L.linkFromHash(`Here: ${url} (phrase to follow)`), { locked: r }, "and in a pasted message");
  eq(L.linkFromHash(`#sn=${open}`), { claim }, "an unlocked one reads as before");
  eq([L.linkFromHash(`#sol=${locked}`), L.readLockedBody(open)], [null, null], "a Solana fragment is not one, and an unlocked body is not locked");
  eq([codeFromHash(`#sn=${locked}`), shortCodeFromHash(`#sn=${locked}`), Sol.solanaLinkKind(`#sn=${locked}`)], [null, null, null], "no EVM or Solana reader takes it");

  // the round trip
  eq(await L.unlockClaimBody(locked, PHRASE), claim, "the phrase opens it: the same claim and secret");
  const a1 = await keysFromSeed(await L.claimSeed((await L.unlockClaimBody(locked, PHRASE))!.secret), 0);
  eq(a1.address, (await keysFromSeed(await L.claimSeed(secret), 0)).address, "so the same one-time account");
  for (const p of ["coffee tuesday", " COFFEE  TUESDAY ", "Coffee\u00a0Tuesday"]) eq((await L.unlockClaimBody(locked, p))?.amount, claim.amount, `matched as the EVM lock matches: ${JSON.stringify(p)}`);
  for (const p of ["coffee wednesday", "", "  ", "Coffee Tuesday."]) eq(await L.unlockClaimBody(locked, p), null, `a wrong phrase fails cleanly: ${JSON.stringify(p)}`);
  eq(await L.unlockClaimBody(open, PHRASE), null, "an unlocked body is not opened with a phrase");
  const again = await L.lockClaimBody(claim, PHRASE);
  ok(again !== locked, "locking again: a fresh salt, another link");
  await assert.rejects(() => L.lockClaimBody(claim, " "), /Enter the phrase/);
  await assert.rejects(() => L.lockClaimBody({ ...claim, secret: new Uint8Array(15) }, PHRASE));
  checks += 2;

  // one character changed anywhere, or cut: refused; changed on purpose with its check redone: the seal fails
  let typoOk = true;
  for (let i = 0; i < locked.length; i++)
    for (const ch of ["1", "z", "A"]) {
      if (locked[i] === ch) continue;
      const bad = locked.slice(0, i) + ch + locked.slice(i + 1);
      if (L.readLockedBody(bad) || L.readClaimBody(bad)) typoOk = false;
    }
  ok(typoOk, "a locked link with any one character changed is refused (its check)");
  let cutOk = true;
  for (let i = 1; i < locked.length; i++) if (L.readLockedBody(locked.slice(0, i)) || L.readClaimBody(locked.slice(0, i))) cutOk = false;
  ok(cutOk, "a locked link cut at any length is refused");
  for (const [what, at] of [["network", 1], ["amount", 6], ["salt", 15], ["sealed secret", 30], ["tag", 50]] as const) {
    const b = lb.slice();
    b[at] ^= what === "network" ? 2 : 1; // mainnet to devnet: a network this app reads
    const body = reseal(b);
    eq(await L.unlockClaimBody(body, PHRASE), null, `a changed ${what} with its check redone opens nothing: never another secret`);
  }

  // never another chain's lock
  const solClaim = Sol.newClaim("mainnet", (await import("../src/lib/solanaRings/config")).ringsAssets("mainnet")[0]!, 250n * ONE, () => Uint8Array.from(secret));
  const solLocked = await Sol.lockClaim(solClaim, PHRASE);
  eq(await L.unlockClaimBody(solLocked, PHRASE), null, "a Solana lock with the same secret and phrase never opens as a Starknet link");

  eq(lockPhrase(" A\u00a0B "), "a b", "the phrase matched: spaces made one, lower case");
  eq(LOCK_SCRYPT, { N: 131072, r: 8, p: 1 }, "scrypt at OWASP's floor, fixed for version 2");
}

// ------------------------------------------------------------------ the one-time account

{
  const a1 = await keysFromSeed(await L.claimSeed(secret), 0);
  const a2 = await keysFromSeed(await L.claimSeed(Uint8Array.from(secret)), 0);
  const other = Uint8Array.from(secret);
  other[0] ^= 1;
  const b = await keysFromSeed(await L.claimSeed(other), 0);
  eq(a1.address, a2.address, "the same secret opens the same account");
  ok(a1.address !== b.address, "another secret, another account");
  ok(a1.viewingKey !== a1.accountKey, "its viewing key is not its account key");
  eq((await L.claimSeed(secret)).length, 32, "the seed is 32 bytes");
}

// ------------------------------------------------------------------ claiming

{
  const run = async (h: { open: boolean; balance: bigint }, fee: bigint, move: (amount: bigint) => Promise<string>, after?: { open: boolean; balance: bigint }) => {
    let reads = 0;
    const moved: bigint[] = [];
    try {
      const r = await C.claimAll({
        read: async () => (reads++ === 0 ? h : (after ?? h)),
        fee: async () => fee,
        move: async (a) => {
          moved.push(a);
          return move(a);
        },
      });
      return { r, moved, err: null as string | null };
    } catch (e) {
      return { r: null, moved, err: (e as Error).message };
    }
  };
  const F = ONE / 4n;
  const notOpen = await run({ open: false, balance: 0n }, F, async () => "0x1");
  eq([notOpen.r, notOpen.moved], [{ state: "empty", open: false }, []], "not open yet: nothing moved");
  eq(C.claimMessage(notOpen.r!), C.LINK_NOT_READY, "said: nothing has arrived yet");
  const used = await run({ open: true, balance: 0n }, F, async () => "0x1");
  eq([used.r, C.claimMessage(used.r!)], [{ state: "empty", open: true }, C.LINK_EMPTY], "empty: claimed or taken back, said");
  const small = await run({ open: true, balance: F }, F, async () => "0x1");
  eq([small.r?.state, small.moved], ["too_small", []], "no more than the fee: nothing moved");
  const good = await run({ open: true, balance: 10n * ONE + F }, F, async () => "0xabc");
  eq([good.r, good.moved], [{ state: "claimed", amount: 10n * ONE, txHash: "0xabc" }, [10n * ONE]], "a claim moves all but the fee: they get what was sent");
  const free = await run({ open: true, balance: 3n * ONE }, 0n, async () => "0xdef");
  eq(free.moved, [3n * ONE], "no fee asked: all of it");
  const lost = await run({ open: true, balance: 2n * ONE }, F, async () => {
    throw new Error("Failed to fetch");
  }, { open: true, balance: 0n });
  eq([lost.err, lost.moved.length], [C.LINK_GONE_AFTER, 1], "a failed move with the link empty after: said, never moved again");
  const failed = await run({ open: true, balance: 2n * ONE }, F, async () => {
    throw new Error("Starknet is busy. Try again later.");
  });
  eq(failed.err, "Starknet is busy. Try again later.", "a failure with the money still there says why");
  eq([C.linkStanding({ open: true, balance: 1n }, true), C.linkStanding({ open: true, balance: 0n }, true), C.linkStanding({ open: true, balance: 0n }, false)], ["waiting", "used", "not_paid"], "a sent link's standing");
}

// ------------------------------------------------------------------ payroll rows paid by link

const addr = (i: number) => `0x${(0x5000n + BigInt(i) * 0x1000003n).toString(16)}${"ab".repeat(20)}`;
{
  const list = `name,address,amount\nAda,${addr(1)},10\nBo,,5\nCy,,7`;
  const off = P.parseStarknetPayrollCsv(list, USDC);
  eq(off.rows.map((r) => r.error), [null, "Add their private account on Starknet.", "Add their private account on Starknet."], "no links: a row with no account is refused");
  const on = P.parseStarknetPayrollCsv(list, USDC, { links: true });
  eq(on.rows.map((r) => [r.error, Boolean(r.link)]), [[null, false], [null, true], [null, true]], "links on: a row with no account is paid by link");
  eq(P.addressesToCheck(on.rows, new Map()), [P.starknetAddressText(addr(1))], "a link row isn't looked up");
  const checked = P.checkRecipients(on.rows, new Map([[P.starknetAddressText(addr(1))!, "ready" as const]]), OWNER);
  ok(checked[1]!.link && !checked[1]!.error, "a link row passes the account check");
  const s = P.summarize(checked, 100n * ONE, ONE / 4n);
  eq([s.ready, s.proofs, s.links, s.fees], [3, 3, 2, (5n * ONE) / 4n], "one payment proof and two link opens; Gloam's fee once for the proof and twice per link");
  eq(P.estimateProofs([{ address: "", link: true }, ...Array.from({ length: 8 }, () => ({ address: "", link: true }))]), 2, "links cost a first payment's room: 8 to a proof");
}

type Kept = { id: string; address: string; open: boolean; paid: boolean };
function linkHarness(opts: { saveFailsAt?: number; openFails?: boolean } = {}) {
  const kept: Kept[] = [];
  const saved: PayrollRun[] = [];
  const ledger = new Map<string, bigint>();
  const fees: bigint[] = [];
  let saves = 0;
  let n = 0;
  const deps: import("../src/lib/starknetPrivacy/payroll").PayrollDeps = {
    async save(run) {
      saves++;
      if (opts.saveFailsAt !== undefined && saves === opts.saveFailsAt) throw new Error("QuotaExceededError");
      saved.push(JSON.parse(JSON.stringify(run)) as PayrollRun);
    },
    async newLink() {
      const k = { id: `l${kept.length}`, address: `0x1${kept.length}`, open: false, paid: false };
      kept.push(k);
      return { id: k.id, address: k.address };
    },
    async openLink(id) {
      const k = kept.find((x) => x.id === id)!;
      // Kept and saved in the run before its account opens.
      assert.ok(saved.at(-1)!.rows.some((r) => r.link?.id === id), "the link is saved in the run before its account opens");
      checks++;
      if (opts.openFails) throw new Error("Starknet is busy. Try again later.");
      k.open = true;
    },
    async onPaid(rows) {
      for (const r of rows) if (r.link?.id) kept.find((x) => x.id === r.link!.id)!.paid = true;
    },
    async prove(payments) {
      for (const p of payments) if (p.link) ok(kept.find((k) => k.address === p.address)?.open, "a link is open before the proof that pays it");
      const links = BigInt(payments.filter((p) => p.link).length);
      return { count: payments.length, spends: [`0xa${n}`], change: [`0xc${n}`], provedAt: 1, fee: (ONE / 4n) * (1n + 2n * links), payload: payments };
    },
    async send(p) {
      for (const x of p.payload as { address: string; amount: bigint }[]) ledger.set(x.address, (ledger.get(x.address) ?? 0n) + x.amount);
      fees.push(p.fee);
      return `0x7${n++}`;
    },
    async confirm() {},
    async resolve() {
      return { state: "pending" };
    },
    message: (e) => (e instanceof Error ? e.message : String(e)),
    sleep: async () => {},
    now: () => 1,
    stopRequested: () => false,
  };
  return { deps, kept, saved, ledger, fees };
}

{
  const rows = P.checkRecipients(P.parseStarknetPayrollCsv(`name,address,amount\nAda,${addr(1)},10\nBo,,5\nCy,,7`, USDC, { links: true }).rows, new Map([[P.starknetAddressText(addr(1))!, "ready" as const]]), OWNER);
  const mk = () => P.newRun({ id: "r1", network: "devnet", owner: OWNER, token: "0x1", rows, now: 1 });
  ok(mk().rows[1]!.link && mk().rows[1]!.address === "", "a link row starts with no account");

  const h = linkHarness();
  const out = await P.runPayroll(mk(), h.deps);
  eq(out.state, "done", "a run with links finishes");
  eq(h.kept.map((k) => [k.open, k.paid]), [[true, true], [true, true]], "two links kept, opened and marked paid");
  eq([h.ledger.get("0x10"), h.ledger.get("0x11")], [5n * ONE, 7n * ONE], "each link's account is paid (the claim fee is added by the session)");
  eq([out.proofs, BigInt(out.feesPaid)], [1, (5n * ONE) / 4n], "one proof for all three, Gloam's fee for it and twice per link");
  ok(out.rows.slice(1).every((r) => r.link?.id && r.link.open && r.address.startsWith("0x1")), "link rows keep their link and its account");
  const csv = P.resultsCsv(out, USDC, (id) => `https://www.gloam.trade/c#sn=${id}`).split("\n");
  ok(csv[0]!.includes("claim link") && csv[2]!.includes("https://www.gloam.trade/c#sn=l0") && !csv[1]!.includes("#sn="), "the results file carries each paid link, and only links");

  // The tab closes after a link is kept, before its account opens: resume opens that link, never a second one.
  const h2 = linkHarness({ openFails: true });
  const paused = await P.runPayroll(mk(), h2.deps);
  eq([paused.state, paused.error], ["paused", "Starknet is busy. Try again later."], "a link that can't open pauses the run, with why");
  eq(h2.kept.length, 1, "one link kept");
  ok(paused.rows[1]!.link?.id === "l0" && !paused.rows[1]!.link.open, "the run holds that link, not open");
  // Resumed in a new tab, with the links this browser kept.
  const resumed = linkHarness();
  resumed.kept.push(...h2.kept);
  resumed.saved.push(JSON.parse(JSON.stringify(paused)) as PayrollRun);
  const again = await P.runPayroll(JSON.parse(JSON.stringify(paused)) as PayrollRun, resumed.deps);
  eq(again.state, "done", "resumed to the end");
  eq(resumed.kept.map((k) => k.id), ["l0", "l1"], "the kept link was opened, not made again");

  // A link that can't be saved in the run: nothing opened, nothing sent.
  const h4 = linkHarness({ saveFailsAt: 2 });
  const failed = await P.runPayroll(mk(), h4.deps);
  eq([failed.state, failed.error], ["paused", P.SAVE_FAILED], "can't save the run with its link: paused");
  ok(h4.kept.every((k) => !k.open) && h4.ledger.size === 0, "nothing opened or paid");

  // Links off (no link step): a run with a link row pauses before anything.
  const h5 = linkHarness();
  const noLinks = { ...h5.deps, newLink: undefined, openLink: undefined };
  const off = await P.runPayroll(mk(), noLinks);
  eq([off.state, off.error, h5.ledger.size], ["paused", P.LINKS_OFF, 0], "no link step: paused before anything is sent");

  ok(P.isRun(JSON.parse(JSON.stringify(out))), "a run with links reads back");

  // a link to be locked: the run says so (never the phrase), and the link step works as before
  const lockRun = mk();
  lockRun.rows[1] = { ...lockRun.rows[1]!, link: { lock: true } };
  ok(P.isRun(JSON.parse(JSON.stringify(lockRun))) && !JSON.stringify(lockRun).includes("Coffee"), "a run whose link is to be locked reads back, with no phrase in it");
  const h6 = linkHarness();
  const lockedOut = await P.runPayroll(lockRun, h6.deps);
  eq([lockedOut.state, h6.kept.length], ["done", 2], "and runs as any link run");
  ok(!P.isRun({ ...out, rows: [{ ...out.rows[1]!, link: { id: 5 } }] }), "a bad link id doesn't");
}

// ------------------------------------------------------------------ a schedule with a link row

{
  const SC = await import("../src/lib/starknetPrivacy/payrollSchedule");
  const rows = P.parseStarknetPayrollCsv(`name,address,amount\nAda,${addr(1)},10\nBo,,5`, USDC, { links: true }).rows;
  const s = SC.newSchedule({ id: "s", name: "T", network: "devnet", owner: OWNER, token: "0x1", cadence: { kind: "weekly", weekday: 5 }, startsOn: "2026-11-27", people: SC.peopleFromRows(rows), now: 1 });
  ok(SC.isSchedule(JSON.parse(JSON.stringify(s))), "a schedule with a person paid by link reads back");
  eq(P.parseStarknetPayrollCsv(SC.scheduleListText(s, USDC), USDC, { links: true }).rows.map((r) => Boolean(r.link)), [false, true], "and loads back as a link row (a new link each payday)");
}

// ------------------------------------------------------------------ sent links

{
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  const key = SL.sentLinksKey("devnet", OWNER);
  const store = SL.sentLinksStore({ key, cipher: await S.runCipher(77n, OWNER, SL.SENT_LINKS_DOMAIN), storage });
  const link = (i: number, state: "new" | "open" | "paid" | "used"): import("../src/lib/starknetPrivacy/sentLinks").StarknetSentLink => ({
    v: 1,
    id: `l${i}`,
    network: "devnet",
    owner: OWNER,
    secret: L.hexOf(secret),
    address: `0x${(1000 + i).toString(16)}`,
    amount: "5000000",
    claimFee: "250000",
    name: `Person ${i}`,
    createdAt: i,
    state,
  });
  await store.save(link(0, "paid"));
  for (let i = 1; i <= 55; i++) await store.save(link(i, "used"));
  const all = await store.load();
  ok(all.some((l) => l.id === "l0"), "a link still waiting is never dropped");
  eq(all.length, 51, "fifty used links kept besides");
  ok(!mem.get(key)!.includes(L.hexOf(secret)), "the secret is sealed");
  await store.save(link(60, "paid"));
  await store.update("l60", (l) => ({ ...l, state: "used", takenBack: true }));
  const l0 = (await store.load()).find((l) => l.id === "l60")!;
  eq([l0.state, l0.takenBack], ["used", true], "a link marked taken back");
  eq(SL.sentLinkUrl(l0, "https://www.gloam.trade"), L.claimLinkUrl({ network: "devnet", token: 0, amount: 5_000_000n, secret }, "https://www.gloam.trade"), "its URL is the link");
  await store.update("l0", (l) => ({ ...l, state: "used" }));
  ok(!(await store.load()).some((l) => l.id === "l0"), "once used, the oldest makes room");
  ok(!SL.isSentLink({ ...l0, secret: "nothex" }) && !SL.isSentLink({ ...l0, state: "lost" }), "a bad record doesn't read");

  // a link locked with a phrase: the secret kept (Take back), the locked link shared
  const lockedBody = await L.lockClaimBody({ network: "devnet", token: 0, amount: 5_000_000n, secret }, "Coffee Tuesday");
  await store.save({ ...link(70, "paid"), locked: lockedBody });
  const l70 = (await store.load()).find((l) => l.id === "l70")!;
  eq([l70.locked, l70.secret, SL.isLockedLink(l70)], [lockedBody, L.hexOf(secret), true], "kept with its secret and its locked link");
  eq(SL.sentLinkUrl(l70, "https://www.gloam.trade"), `https://www.gloam.trade/c#sn=${lockedBody}`, "Copy gives the locked link");
  ok(!mem.get(key)!.includes(lockedBody), "sealed, the locked link too");
  const otherLock = await L.lockClaimBody({ network: "devnet", token: 0, amount: 1n, secret }, "Coffee Tuesday");
  const mismatched = { ...l70, locked: otherLock };
  ok(SL.isSentLink(mismatched) && !SL.isLockedLink(mismatched), "a locked copy that isn't this link is ignored, and the record (the money) still reads");
  eq(SL.sentLinkUrl(mismatched, "https://www.gloam.trade"), L.claimLinkUrl({ network: "devnet", token: 0, amount: 5_000_000n, secret }, "https://www.gloam.trade"), "so Copy never shares another link");
  ok(!SL.isSentLink({ ...l70, locked: 5 }), "a locked copy that isn't text doesn't read");
  const runsKey = await S.runCipher(77n, OWNER);
  await assert.rejects(runsKey.open(mem.get(key)!));
  checks++;
}

// ------------------------------------------------------------------ the seed per network (versions 3 and 4)

{
  const secret = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
  const v1: import("../src/lib/starknetPrivacy/claimLink").StarknetClaim = { network: "sepolia", token: 0, amount: 5_000_000n, secret };
  // links made with main before the seed named its network (pinned bytes): they read and open as they always did
  const OLD = "tVmky1j9hDeQDDtTT5nDRE8iamkSAjBh1U9WyaWrt";
  const OLD_LOCKED = "5fesRxo4ECUL76UJFCrZBqFWBVZYywCRJcm2qiHgE9bCn3LP6Vz6CytevDHh663nxPbWcPKqGfbHpF5W";
  eq(L.claimBody(v1), OLD, "a link from before is the same bytes as ever");
  eq(L.readClaimBody(OLD), v1, "and reads with no seed version");
  const oldClaim = (await L.unlockClaimBody(OLD_LOCKED, "Coffee Tuesday"))!;
  eq(oldClaim, v1, "a locked link from before opens with its phrase, with no seed version");
  const oldAccount = (await keysFromSeed(await L.claimSeed(secret), 0)).address;
  for (const network of ["mainnet", "sepolia", "devnet"] as const) {
    eq((await keysFromSeed(await L.linkAccountSeed(L.readClaimBody(OLD)!, network), 0)).address, oldAccount, `a link from before opens its one account on ${network} (the seed from before)`);
  }
  eq((await keysFromSeed(await L.linkAccountSeed(SL.sentLinkKey({ secret: L.hexOf(secret) }), "sepolia"), 0)).address, oldAccount, "a Sent link kept before takes back the account it paid");

  // new links: version 3 (4 locked), the account on its own network only
  const v2 = { ...v1, seed: 2 as const };
  const body = L.claimBody(v2);
  eq([L.unbase58(body)![0], body.length > 0], [3, true], "a new link is version 3");
  eq(L.readClaimBody(body), v2, "and reads back with its seed");
  eq(L.claimFromHash(`Here: https://www.gloam.trade/c#sn=${body}`), v2, "from a pasted message too");
  const addr = async (network: "mainnet" | "sepolia" | "devnet") => (await keysFromSeed(await L.linkAccountSeed(v2, network), 0)).address;
  const [onMain, onSepolia, onDev] = [await addr("mainnet"), await addr("sepolia"), await addr("devnet")];
  ok(new Set([onMain, onSepolia, onDev, oldAccount]).size === 4, "one secret: a different account on each network, and none is the one from before");
  eq(await L.claimSeedV2(secret, "sepolia"), await L.linkAccountSeed(v2, "sepolia"), "the seed is claimSeedV2 of the network it opens on");
  const { hkdfSync } = await import("node:crypto");
  eq(Buffer.from(await L.claimSeedV2(secret, "mainnet")).toString("hex"), Buffer.from(hkdfSync("sha256", secret, "gloam/starknet-claim/v2", "account/mainnet", 32)).toString("hex"), "HKDF-SHA256, salt gloam/starknet-claim/v2, info account/<network>");
  const locked = await L.lockClaimBody(v2, "Coffee Tuesday");
  eq([L.unbase58(locked)![0], locked.length], [4, 80], "locked, it is version 4, the same length");
  eq(L.readLockedBody(locked)?.seed, 2, "its seed shows before unlocking");
  eq(await L.unlockClaimBody(locked, "coffee tuesday"), v2, "the phrase opens it with its seed");
  // the version is in the head the lock binds: turned back to 2 with its check redone, it opens nothing
  const raw = L.unbase58(locked)!;
  raw[0] = 2;
  let h = 0x811c9dc5;
  for (const b of raw.subarray(0, raw.length - 4)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  raw.set([h & 255, (h >>> 8) & 255, (h >>> 16) & 255, h >>> 24], raw.length - 4);
  const downgraded = L.base58(raw);
  ok(L.readLockedBody(downgraded) && L.readLockedBody(downgraded)!.seed === undefined, "a version 4 link turned into a 2 still reads as a lock");
  eq(await L.unlockClaimBody(downgraded, "Coffee Tuesday"), null, "but its phrase no longer opens it: the seed version can't be changed");
  // Sent links keep the version, and a locked copy must match it
  const rec = { network: "sepolia" as const, amount: "5000000", secret: L.hexOf(secret), seed: 2 as const };
  eq(SL.sentLinkClaim(rec), v2, "a Sent link kept with the new seed gives the new link");
  eq(SL.sentLinkKey(rec), { secret, seed: 2 }, "and opens the new account");
  ok(SL.lockedMatches(locked, rec) && !SL.lockedMatches(locked, { ...rec, seed: undefined }), "a locked copy matches only the same seed");
  ok(!SL.lockedMatches(OLD_LOCKED, rec), "an old lock is not a new link's");
  const base = { v: 1, id: "x", network: "sepolia", owner: "0x1", secret: L.hexOf(secret), address: "0x2", amount: "1", claimFee: "0", name: "", createdAt: 1, state: "paid" };
  ok(SL.isSentLink(base) && SL.isSentLink({ ...base, seed: 2 }) && !SL.isSentLink({ ...base, seed: 3 }), "a record reads with no seed or seed 2, never another");
}

// ------------------------------------------------------------------ the link step locks before it keeps

{
  const { starknetLinkDeps } = await import("../src/lib/starknetPrivacy/claimSession");
  const { STARKNET_ACCOUNT_CLASS_HASH } = await import("../src/lib/starknetPrivacy/config");
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  const store = SL.sentLinksStore({ key: "k", cipher: await S.runCipher(78n, OWNER, SL.SENT_LINKS_DOMAIN), storage });
  // newLink reads only these from the session: its network, account class, address and relay fee
  const session = { cfg: { network: "devnet", accountClassHash: STARKNET_ACCOUNT_CLASS_HASH }, address: OWNER, relayInfo: { fee: {}, relayer: "" } } as unknown as import("../src/lib/starknetPrivacy/session").StarknetSession;
  const token = { symbol: "USDC", name: "USD Coin", address: "0x1", decimals: 6 };
  const lockedDeps = starknetLinkDeps(session, token, store, "https://www.gloam.trade", 1, { phrase: "Coffee Tuesday" });
  const made = await lockedDeps.newLink({ name: "Ada", amount: 3n * ONE, runId: "r" });
  const kept = (await store.load()).find((l) => l.id === made.id)!;
  ok(kept.locked && SL.isLockedLink(kept), "a link made with a phrase is kept locked from the start");
  const opened = (await L.unlockClaimBody(kept.locked!, "coffee tuesday"))!;
  // the writers stay on versions 1 and 2 until WRITE_SEED_V2 is turned on (after the SDK reader is released)
  eq(L.WRITE_SEED_V2, false, "new links keep the seed from before for now");
  eq([L.hexOf(opened.secret), opened.amount, opened.network, opened.seed, kept.seed], [kept.secret, 3n * ONE, "devnet", undefined, undefined], "its phrase opens the very secret kept for Take back, with no seed version");
  eq(L.unbase58(kept.locked!)![0], 2, "a locked new link is still version 2");
  eq(`0x${BigInt((await keysFromSeed(await L.claimSeed(opened.secret), 0, STARKNET_ACCOUNT_CLASS_HASH)).address).toString(16)}`, made.address, "so the same one-time account the run pays, from the seed from before");
  eq(L.unbase58(L.claimBody(SL.sentLinkClaim(kept)))![0], 1, "Copy shares a version 1 link, which every SDK reads");
  eq(L.readClaimBody(L.claimBody(SL.sentLinkClaim(kept))), SL.sentLinkClaim(kept), "and it reads back as kept");
  // turned on, the same writer gives the seed per network
  const on = await L.newLinkSeed(opened.secret, "devnet", true);
  eq([Buffer.from(on.seed).toString("hex"), on.tag], [Buffer.from(await L.claimSeedV2(opened.secret, "devnet")).toString("hex"), { seed: 2 }], "turned on: the seed per network, tagged 2");
  const off = await L.newLinkSeed(opened.secret, "devnet");
  eq([Buffer.from(off.seed).toString("hex"), off.tag], [Buffer.from(await L.claimSeed(opened.secret)).toString("hex"), {}], "by default: the seed from before, no tag");
  const plain = await starknetLinkDeps(session, token, store, "https://www.gloam.trade", 1, { phrase: "   " }).newLink({ name: "Bo", amount: ONE, runId: "r" });
  ok(!(await store.load()).find((l) => l.id === plain.id)!.locked, "an empty phrase leaves the link unlocked, as before");
  const none = await starknetLinkDeps(session, token, store, "https://www.gloam.trade", 1).newLink({ name: "Cy", amount: ONE, runId: "r" });
  ok(!(await store.load()).find((l) => l.id === none.id)!.locked, "payroll's link step (no phrase) is unchanged");
  ok(!mem.get("k")!.includes("Coffee") && !mem.get("k")!.includes("coffee"), "the phrase is never kept");

  // the screen: a link meant to be locked never finishes without its phrase
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/components/app/StarknetLinks.tsx", import.meta.url), "utf8");
  ok(/if \(needsPhrase\(fresh\) && !hasPhrase\(linkPhrase\)\) \{\s*setError\(PHRASE_AGAIN\);\s*return;/.test(src), "a resumed link that was to be locked asks for the phrase again, never makes it unlocked");
  ok(/links\.linkDeps\(needsPhrase\(fresh\) \? \{ phrase: linkPhrase \} : \{\}\)/.test(src), "and the phrase goes to the link step only for that link");
  for (const f of ["src/components/app/StarknetLinks.tsx", "src/components/app/StarknetClaimLanding.tsx", "src/components/app/ClaimPhrase.tsx", "src/lib/claimLock.ts"]) {
    const code = readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    ok(!code.includes("\u2014") && !/happy to/i.test(code), `${f}: no em dash, never "happy to"`);
  }
}

console.log(`selftest-starknet-claim-links: ${checks} checks passed`);
