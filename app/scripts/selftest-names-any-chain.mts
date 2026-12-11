/**
 * Self-test: Gloam names from any chain (lib/namesAnyChain, lib/namesQuote,
 * lib/namesDesk). The quote's amounts and rounding, matching a payment to its
 * quote, one name per quote and never twice, never both registered and
 * refunded, the refund timing, the payout and partner fee, the seal at rest,
 * and that nothing answers while the flag is off. The desk runs against a
 * pretend chain and registry here: nothing is proved, signed or sent.
 *
 * Run from app/:  pnpm dlx tsx --tsconfig tsconfig.json scripts/selftest-names-any-chain.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Address, Hex } from "viem";
import {
  NAME_LAND_WINDOW_MS,
  NAME_PAY_GRACE_MS,
  NAME_QUOTE_TTL_MS,
  isQuoteId,
  nameQuoteNote,
  nameQuoteDone,
  namesAnyChainOn,
  newQuoteId,
  quoteIdInNote,
} from "../src/lib/namesAnyChain";
import { MARGIN_BPS_STABLE, MARGIN_BPS_VOLATILE, MAX_QUOTE_USD, amountStep, quoteAmounts, refundFloorWei, tokenText, usdFraction } from "../src/lib/namesQuote";
import {
  MAX_REFUNDS_PER_QUOTE,
  QuoteRefused,
  createQuote,
  judgePayment,
  landWindowOver,
  mayStartRegister,
  memoryDeskStore,
  paymentKey,
  quoteState,
  runDesk,
  type DeskChain,
  type DeskDeps,
  type DeskNote,
  type DeskVault,
  type NameTx,
  type NamesSide,
  type OutAttempt,
  type QuoteRecord,
  type SendPlan,
} from "../src/lib/namesDesk";
import { openNote, sealKeyBytes, sealNote } from "../src/lib/namesDeskStore";
import { feeProblem } from "../src/lib/partnerFees";
import { getNetwork } from "../src/lib/networks";
import { generateReceiveKey } from "@gloamtrade/sdk";

let passed = 0;
const ok = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
};

const E18 = 10n ** 18n;
const h = (n: bigint | number): Hex => `0x${BigInt(n).toString(16).padStart(64, "0")}` as Hex;
const USDC: Address = "0x00000000000000000000000000000000000000c1";
const CLOAK: Address = "0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877";
const WALLET: Address = "0x00000000000000000000000000000000000000d1";
const HOLDER: Address = "0x00000000000000000000000000000000000000a1";
const TAG = "gloamr1.user";
const PQ_TAG = "gloamr2.user";
const PAYOUT = "gloamr1.payout";
const PARTNER_TAG = (await generateReceiveKey({ postQuantum: false })).tag;
const VAULT: DeskVault = { chainId: 99901, pool: "0x10c4b04c78c9d4713877f36f0ded13ac61f487e1", legacy: false };

// ---------------------------------------------------------------- quotes

await ok("usdFraction keeps 16 digits and refuses nonsense", () => {
  assert.deepEqual(usdFraction(1), { num: 1_000_000_000_000_000n, den: 10n ** 15n });
  const f = usdFraction(0.000123)!;
  assert.equal(Number(f.num) / Number(f.den), 0.000123);
  assert.equal(usdFraction(0), null);
  assert.equal(usdFraction(-1), null);
  assert.equal(usdFraction(NaN), null);
  assert.equal(usdFraction(Infinity), null);
});

await ok("a stablecoin quote is $GLOAM at its price, plus the stable margin, rounded up to the cent", () => {
  // 100 GLOAM at $0.05 = $5.00; 2% margin = $5.10 in 6-decimal USDC
  const a = quoteAmounts({ gloamWei: 100n * E18, gloamUsd: 0.05, assetUsd: 1, decimals: 6, stable: true, feeCents: 0 });
  assert.ok(!("problem" in a));
  assert.equal(a.nameWei, 5_100_000n);
  assert.equal(a.feeWei, 0n);
  assert.equal(a.amountWei, 5_100_000n);
  assert.ok(Math.abs(a.usd - 5) < 1e-9);
  assert.equal(MARGIN_BPS_STABLE, 200);
  // 18-decimal USDC (BNB Chain) rounds to the cent too
  const b = quoteAmounts({ gloamWei: 100n * E18, gloamUsd: 0.05, assetUsd: 1, decimals: 18, stable: true, feeCents: 0 });
  assert.ok(!("problem" in b));
  assert.equal(b.nameWei, 51n * 10n ** 17n);
  // a price that would come to a fraction of a cent is rounded up, never down
  const c = quoteAmounts({ gloamWei: 1n * E18, gloamUsd: 0.0123, assetUsd: 1, decimals: 6, stable: true, feeCents: 0 });
  assert.ok(!("problem" in c));
  assert.equal(c.nameWei, 20_000n); // $0.012546 -> $0.02
});

await ok("a volatile token quote takes the wider margin and is never below the dollar value", () => {
  // 1,000 GLOAM at $0.01 = $10; 5% margin = $10.50; CLOAK at $0.0004 -> 26,250 CLOAK
  const a = quoteAmounts({ gloamWei: 1000n * E18, gloamUsd: 0.01, assetUsd: 0.0004, decimals: 18, stable: false, feeCents: 0 });
  assert.ok(!("problem" in a));
  assert.equal(MARGIN_BPS_VOLATILE, 500);
  assert.equal(a.nameWei, 26_250n * E18);
  // ETH at $3,000: $10.50 -> 0.0035 ETH, rounded up to 6 decimals
  const e = quoteAmounts({ gloamWei: 1000n * E18, gloamUsd: 0.01, assetUsd: 3000, decimals: 18, stable: false, feeCents: 0 });
  assert.ok(!("problem" in e));
  assert.equal(e.nameWei, 3_500_000_000_000_000n);
  assert.equal(e.nameWei % amountStep(18, false), 0n);
  // worth at least the margin-free dollars at the quote's prices
  assert.ok((Number(e.nameWei) / 1e18) * 3000 >= 10.5 - 1e-9);
});

await ok("a partner's flat fee is converted at the same price and added on top", () => {
  const a = quoteAmounts({ gloamWei: 100n * E18, gloamUsd: 0.05, assetUsd: 1, decimals: 6, stable: true, feeCents: 25 });
  assert.ok(!("problem" in a));
  assert.equal(a.feeWei, 250_000n);
  assert.equal(a.amountWei, a.nameWei + a.feeWei);
  assert.equal(a.feeUsd, 0.25);
  // HYPE at $25: 25 cents is 0.01 HYPE
  const b = quoteAmounts({ gloamWei: 100n * E18, gloamUsd: 0.05, assetUsd: 25, decimals: 18, stable: false, feeCents: 25 });
  assert.ok(!("problem" in b));
  assert.equal(b.feeWei, 10n ** 16n);
  // a fee outside 1 to 100 cents is no fee
  for (const feeCents of [0, -5, 101, 2.5]) {
    const c = quoteAmounts({ gloamWei: 100n * E18, gloamUsd: 0.05, assetUsd: 1, decimals: 6, stable: true, feeCents });
    assert.ok(!("problem" in c));
    assert.equal(c.feeWei, 0n);
  }
});

await ok("no quote without both prices, for a free name, or past the dollar ceiling", () => {
  const base = { gloamWei: 100n * E18, gloamUsd: 0.05, assetUsd: 2, decimals: 18, stable: false, feeCents: 0 };
  assert.ok("problem" in quoteAmounts({ ...base, gloamUsd: NaN }));
  assert.ok("problem" in quoteAmounts({ ...base, assetUsd: 0 }));
  assert.ok("problem" in quoteAmounts({ ...base, gloamWei: 0n }));
  assert.ok("problem" in quoteAmounts({ ...base, gloamUsd: (MAX_QUOTE_USD + 1) / 100 }));
  // a stablecoin needs no price of its own
  assert.ok(!("problem" in quoteAmounts({ ...base, assetUsd: NaN, stable: true, decimals: 6 })));
});

await ok("the refund floor is a quarter in the token, and unknown without a price", () => {
  assert.equal(refundFloorWei(1, 6, true), 250_000n);
  assert.equal(refundFloorWei(0.5, 18, false), 5n * 10n ** 17n);
  assert.equal(refundFloorWei(null, 18, false), null);
  assert.equal(tokenText(5_100_000n, 6), "5.1");
  assert.equal(tokenText(3_500_000_000_000_000n, 18), "0.0035");
});

await ok("quote ids are random, well formed and found in a payment's note", () => {
  const ids = new Set(Array.from({ length: 200 }, () => newQuoteId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.ok(isQuoteId(id), id);
  const id = newQuoteId();
  const note = nameQuoteNote("abcdefghijklmnopqrst", id);
  assert.ok(note.length <= 80, `${note.length}`);
  assert.equal(quoteIdInNote(note), id);
  assert.equal(quoteIdInNote(`for ${id}, thanks`), id);
  assert.equal(quoteIdInNote(null), null);
  assert.equal(quoteIdInNote("nq_short"), null);
  assert.equal(quoteIdInNote(`x${id}`), null);
  assert.equal(quoteIdInNote(`${id}x`), null);
  assert.equal(isQuoteId(`${id} `), false);
});

// ---------------------------------------------------------------- matching

const quoteFor = (over: Partial<QuoteRecord> = {}): QuoteRecord => ({
  v: 1,
  id: newQuoteId(),
  name: "duke",
  years: 1,
  tag: TAG,
  holder: HOLDER,
  chainId: VAULT.chainId,
  asset: USDC,
  symbol: "USDC",
  decimals: 6,
  amountWei: "5100000",
  feeWei: "0",
  gloamWei: (100n * E18).toString(),
  usd: 5,
  feeUsd: 0,
  partner: null,
  createdAt: 1_000_000,
  expiresAt: 1_000_000 + NAME_QUOTE_TTL_MS,
  ...over,
});

await ok("a payment is matched to its quote by chain, token, amount, time and who holds the quote", () => {
  const q = quoteFor();
  const p = { key: "99901:0x1", chainId: q.chainId, asset: q.asset, amountWei: q.amountWei, at: q.createdAt + 60_000, quoteId: q.id };
  const ctx = { taken: null, floor: 250_000n, refundsSoFar: 0 };
  assert.deepEqual(judgePayment(q, p, ctx), { kind: "pay" });
  assert.deepEqual(judgePayment(q, { ...p, amountWei: "6000000" }, ctx), { kind: "pay" });
  assert.deepEqual(judgePayment(q, p, { ...ctx, taken: p.key }), { kind: "pay" });
  assert.deepEqual(judgePayment(q, { ...p, at: q.expiresAt + NAME_PAY_GRACE_MS }, ctx), { kind: "pay" });
  assert.deepEqual(judgePayment(q, { ...p, quoteId: null }, ctx), { kind: "hold", why: "no_quote" });
  assert.deepEqual(judgePayment(null, p, ctx), { kind: "hold", why: "unknown_quote" });
  assert.deepEqual(judgePayment(q, { ...p, chainId: 56 }, ctx), { kind: "refund", why: "wrong_chain" });
  assert.deepEqual(judgePayment(q, { ...p, asset: CLOAK }, ctx), { kind: "refund", why: "wrong_token" });
  assert.deepEqual(judgePayment(q, { ...p, amountWei: "5099999" }, ctx), { kind: "refund", why: "short" });
  assert.deepEqual(judgePayment(q, { ...p, at: q.expiresAt + NAME_PAY_GRACE_MS + 1 }, ctx), { kind: "refund", why: "late" });
  assert.deepEqual(judgePayment(q, p, { ...ctx, taken: "99901:0xother" }), { kind: "refund", why: "already_paid" });
  // too small to be worth a refund, no price for the floor, or the quote has had its refunds: held
  assert.deepEqual(judgePayment(q, { ...p, amountWei: "1000" }, ctx), { kind: "hold", why: "short:too_small" });
  assert.deepEqual(judgePayment(q, { ...p, chainId: 56 }, { ...ctx, floor: null }), { kind: "hold", why: "wrong_chain:too_small" });
  assert.deepEqual(judgePayment(q, { ...p, chainId: 56 }, { ...ctx, refundsSoFar: MAX_REFUNDS_PER_QUOTE }), { kind: "hold", why: "wrong_chain:too_many" });
});

await ok("refund timing: no registration starts in the last minutes of the window, which is 15 minutes", () => {
  assert.equal(NAME_LAND_WINDOW_MS, 15 * 60_000);
  const seen = 5_000_000;
  assert.equal(mayStartRegister(seen, seen), true);
  assert.equal(mayStartRegister(seen, seen + 11 * 60_000), true);
  assert.equal(mayStartRegister(seen, seen + 12 * 60_000), false);
  assert.equal(landWindowOver(seen, seen + 15 * 60_000 - 1), false);
  assert.equal(landWindowOver(seen, seen + 15 * 60_000), true);
});

// ---------------------------------------------------------------- the pretend world

type World = ReturnType<typeof makeWorld>;

function makeWorld(opts: { pq?: boolean; price?: bigint } = {}) {
  let clock = 10_000_000;
  let counter = 1n;
  const fresh = () => h(counter++ * 7919n + 1_000_000n);
  const store = memoryDeskStore();
  const spent = new Set<string>();
  const seen = new Set<string>();
  const board: { commitment: Hex; note: DeskNote; text: string | null; at: number }[] = [];
  const memos: { commitment: Hex; sealed: string }[] = [];
  const sends: { plan: SendPlan; from: Hex }[] = [];
  const nf = (n: DeskNote) => h(BigInt(n.commitment) + 1n) as Hex;
  const mode = { secure: "swept" as "swept" | "failed" | "unconfirmed" | "not_settled", send: "ok" as "ok" | "fail", memo: "ok" as "ok" | "fail" };
  let price = opts.price ?? 100n * E18;
  const registry = new Map<string, Address>();
  let allowance = 0n;
  let nonce = 0;
  let mined = 0;
  const txs = new Map<Hex, { tx: NameTx; q: QuoteRecord; priceWei: bigint; outcome: "pending" | "landed" | "reverted" }>();
  const signed: NameTx["what"][] = [];
  let broadcasts = 0;
  const fees: { hash: Hex; fee: bigint }[] = [];

  const chain: DeskChain = {
    async scan(_v, from) {
      const payments = board
        .filter((b) => !spent.has(nf(b.note)))
        .map((b) => ({ commitment: b.commitment, nullifier: nf(b.note), amountWei: b.note.amountWei, asset: b.note.asset, note: b.text, received: b.note, at: b.at }));
      return { payments: from >= 0n ? payments : [], scannedTo: 100n };
    },
    async head() {
      return 100n;
    },
    async spent(_v, n) {
      return spent.has(n);
    },
    async seen(_v, c) {
      return seen.has(c);
    },
    async nullifierOf(n) {
      return nf(n);
    },
    async secure(_v, note, keep) {
      if (spent.has(nf(note))) return { status: "already_spent", reason: null };
      if (mode.secure === "not_settled") return { status: "not_settled", reason: null };
      const f: DeskNote = { secret: fresh(), commitment: fresh(), amountWei: note.amountWei, asset: note.asset };
      await keep(f);
      if (mode.secure === "swept") {
        spent.add(nf(note));
        seen.add(f.commitment);
      }
      return { status: mode.secure, reason: null };
    },
    async send(_v, note, plan, keep) {
      const a: OutAttempt = {
        kind: plan.kind,
        from: "0x" as Hex,
        commitments: [fresh(), fresh()],
        memos: [],
        hash: null,
        at: clock,
      };
      a.memos.push({ commitment: a.commitments[0], sealed: `to:${plan.pay.to}:${plan.pay.wei}`, posted: false });
      if (plan.rest && BigInt(note.amountWei) > plan.pay.wei) a.memos.push({ commitment: a.commitments[1], sealed: `to:${plan.rest.to}:${BigInt(note.amountWei) - plan.pay.wei}`, posted: false });
      await keep(a);
      if (mode.send === "fail") return { hash: null, problem: "relay down" };
      if (spent.has(nf(note))) return { hash: null, problem: "spent" };
      spent.add(nf(note));
      seen.add(a.commitments[0]);
      seen.add(a.commitments[1]);
      sends.push({ plan, from: note.commitment });
      return { hash: fresh(), problem: null };
    },
    async postMemo(_v, commitment, sealed) {
      if (mode.memo === "fail") throw new Error("memo budget");
      memos.push({ commitment, sealed });
    },
  };

  const names: NamesSide = {
    wallet: WALLET,
    pq: Boolean(opts.pq),
    async read(name) {
      return { free: !registry.has(name), priceWei: price };
    },
    async allowance() {
      return allowance;
    },
    async funds() {
      return { gloamWei: 10n ** 30n, gasOk: true };
    },
    async sign(what, q, priceWei, now) {
      signed.push(what);
      const tx: NameTx = { what, hash: fresh(), nonce: nonce++, raw: "0x02" as Hex, at: now, sentAt: now };
      txs.set(tx.hash, { tx, q, priceWei, outcome: "pending" });
      return tx;
    },
    async broadcast() {
      broadcasts++;
    },
    async status(tx) {
      const t = txs.get(tx.hash)!;
      if (t.outcome === "pending") return mined > tx.nonce ? "dropped" : "pending";
      return t.outcome;
    },
    async heldFor(q, holder) {
      return registry.get(q.name)?.toLowerCase() === holder.toLowerCase();
    },
  };

  /** Mines every pending registry transaction: each lands, or reverts as the registry would. */
  const mine = (force?: "reverted" | "drop") => {
    for (const t of txs.values()) {
      if (t.outcome !== "pending") continue;
      if (force === "drop") {
        mined = Math.max(mined, t.tx.nonce + 1);
        continue;
      }
      let outcome: "landed" | "reverted" = force ?? "landed";
      if (outcome === "landed") {
        if (t.tx.what === "approve") allowance = t.priceWei;
        else if (t.tx.what === "register") {
          if (registry.has(t.q.name) || allowance < price) outcome = "reverted";
          else {
            registry.set(t.q.name, opts.pq && t.q.tag.startsWith("gloamr2") ? WALLET : t.q.holder);
            allowance -= price;
          }
        } else if (t.tx.what === "hand_over") registry.set(t.q.name, t.q.holder);
      }
      t.outcome = outcome;
      mined = Math.max(mined, t.tx.nonce + 1);
    }
  };

  const deps: DeskDeps = {
    store,
    chain,
    names,
    now: () => clock,
    vaults: () => [VAULT],
    refundFloor: async (_c, asset) => (asset === USDC ? 250_000n : null),
    payoutTo: PAYOUT,
    dailyCap: 50,
    countFee: async (_q, _v, hash, fee) => {
      fees.push({ hash, fee });
    },
    isPqTag: (t) => t.startsWith("gloamr2"),
    log: () => undefined,
  };

  const quote = async (over: { name?: string; tag?: string; asset?: Address; feeCents?: number } = {}) =>
    createQuote(
      {
        store,
        names,
        now: () => clock,
        gloamUsd: async () => 0.05,
        token: async (_c, a) => (a === USDC ? { symbol: "USDC", decimals: 6, stable: true, usd: 1 } : { symbol: "CLOAK", decimals: 18, stable: false, usd: 0.0004 }),
        vaultsOn: () => [VAULT],
        head: async () => 42n,
      },
      {
        name: over.name ?? "duke",
        years: 1,
        tag: over.tag ?? TAG,
        holder: HOLDER,
        chainId: VAULT.chainId,
        asset: over.asset ?? USDC,
        partner: over.feeCents ? { id: "p1", source: "link", feeTo: PARTNER_TAG, feeCents: over.feeCents } : null,
      }
    );

  /** A private payment to the desk lands on the board. */
  const pay = (q: { id: string; amountWei: string; asset: Address } | null, over: { amountWei?: string; asset?: Address; text?: string | null } = {}) => {
    const note: DeskNote = { secret: fresh(), commitment: fresh(), amountWei: over.amountWei ?? q!.amountWei, asset: over.asset ?? q!.asset };
    seen.add(note.commitment);
    board.push({ commitment: note.commitment, note, text: over.text !== undefined ? over.text : q ? nameQuoteNote("duke", q.id) : null, at: clock });
    return { note, key: paymentKey(VAULT.chainId, note.commitment), nullifier: nf(note) };
  };

  return {
    deps,
    store,
    registry,
    memos,
    sends,
    signed,
    fees,
    mode,
    spent,
    seen,
    get broadcasts() {
      return broadcasts;
    },
    tick: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
    setPrice: (p: bigint) => {
      price = p;
    },
    mine,
    quote,
    pay,
    run: () => runDesk(deps),
  };
}

const phaseOf = async (w: World, key: string) => (await w.store.getPayment(key))?.phase;

// ---------------------------------------------------------------- quotes in the store

await ok("a quote is kept with its amounts, starts the chain's scan, and reads open then expired", async () => {
  const w = makeWorld();
  const q = await w.quote();
  assert.equal(q.amountWei, "5100000");
  assert.equal(q.gloamWei, (100n * E18).toString());
  assert.equal(await w.store.cursor(VAULT), 42n);
  assert.equal((await quoteState(w.store, q, w.now())).state, "open");
  assert.equal((await quoteState(w.store, q, q.expiresAt + NAME_PAY_GRACE_MS + 1)).state, "expired");
  // a name that's taken, or no price: no quote
  w.registry.set("taken", HOLDER);
  await assert.rejects(w.quote({ name: "taken" }), (e: unknown) => e instanceof QuoteRefused && e.code === "taken");
  const noPrice = await createQuote(
    { store: w.store, names: w.deps.names, now: w.now, gloamUsd: async () => null, token: async () => ({ symbol: "USDC", decimals: 6, stable: true, usd: 1 }), vaultsOn: () => [], head: async () => 0n },
    { name: "fresh", years: 1, tag: TAG, holder: HOLDER, chainId: 99901, asset: USDC, partner: null }
  ).catch((e: unknown) => e);
  assert.ok(noPrice instanceof QuoteRefused && noPrice.code === "no_price");
  // a partner's fee is on the quote only when there is one
  const withFee = await w.quote({ name: "feeone", feeCents: 25 });
  assert.equal(withFee.feeWei, "250000");
  assert.equal(withFee.amountWei, "5350000");
  assert.equal(withFee.partner?.feeTo, PARTNER_TAG);
});

// ---------------------------------------------------------------- the desk

await ok("a paid quote: secured, approved, registered once, paid out, and reads registered", async () => {
  const w = makeWorld();
  const q = await w.quote();
  const p = w.pay(q);
  await w.run();
  assert.equal(await phaseOf(w, p.key), "registering");
  assert.deepEqual(w.signed, ["approve"]);
  // runs while the approval is pending change nothing and sign nothing
  for (let i = 0; i < 3; i++) await w.run();
  assert.deepEqual(w.signed, ["approve"]);
  w.mine();
  await w.run();
  assert.deepEqual(w.signed, ["approve", "register"]);
  w.mine();
  await w.run();
  assert.equal(w.registry.get("duke"), HOLDER);
  assert.equal(await phaseOf(w, p.key), "done");
  assert.deepEqual(w.signed, ["approve", "register"]);
  // the whole payment went to the payout address, and its code was posted
  assert.equal(w.sends.length, 1);
  assert.equal(w.sends[0]!.plan.kind, "payout");
  assert.equal(w.sends[0]!.plan.pay.to, PAYOUT);
  assert.equal(w.sends[0]!.plan.pay.wei, 5_100_000n);
  assert.equal(w.memos.length, 1);
  const st = await quoteState(w.store, q, w.now());
  assert.equal(st.state, "registered");
  assert.ok(nameQuoteDone(st.state));
  // later runs, and the same payment read off the board again, do nothing more
  for (let i = 0; i < 3; i++) await w.run();
  assert.deepEqual(w.signed, ["approve", "register"]);
  assert.equal(w.sends.length, 1);
  assert.equal(w.store.dump().payments, 1);
});

await ok("a slow chain: the same signed register is sent again, never a second one", async () => {
  const w = makeWorld();
  const q = await w.quote();
  w.pay(q);
  await w.run();
  w.mine();
  await w.run();
  const before = w.broadcasts;
  for (let i = 0; i < 4; i++) {
    w.tick(60_000);
    await w.run();
  }
  assert.ok(w.broadcasts > before);
  assert.deepEqual(w.signed, ["approve", "register"]);
});

await ok("two payments for one quote: one name, the other payment refunded to the quote's address", async () => {
  const w = makeWorld();
  const q = await w.quote();
  const a = w.pay(q);
  const b = w.pay(q);
  await w.run();
  w.mine();
  await w.run();
  w.mine();
  await w.run();
  assert.equal(await phaseOf(w, a.key), "done");
  assert.equal(await phaseOf(w, b.key), "refunded");
  assert.equal((await w.store.getPayment(b.key))!.why, "already_paid");
  assert.equal(w.signed.filter((s) => s === "register").length, 1);
  const refund = w.sends.find((s) => s.plan.kind === "refund")!;
  assert.equal(refund.plan.pay.to, TAG);
  assert.equal(refund.plan.pay.wei, 5_100_000n);
  // the refund came straight from the payer's note: it was never moved first
  assert.equal(refund.from, b.note.commitment);
});

await ok("a short payment, a wrong token and a late one are refunded; no quote or dust is held", async () => {
  const w = makeWorld();
  const q = await w.quote();
  const short = w.pay(q, { amountWei: "5000000" });
  w.tick(NAME_QUOTE_TTL_MS + NAME_PAY_GRACE_MS + 1);
  const late = w.pay(q);
  const none = w.pay(null, { amountWei: "9000000", asset: USDC, text: "thanks" });
  const dust = w.pay(q, { amountWei: "1000" });
  const wrong = w.pay(q, { asset: CLOAK, amountWei: (10n ** 22n).toString() });
  await w.run();
  assert.equal(await phaseOf(w, short.key), "refunded");
  assert.equal(await phaseOf(w, late.key), "refunded");
  assert.equal((await w.store.getPayment(late.key))!.why, "late");
  assert.equal(await phaseOf(w, none.key), "held");
  assert.equal(await phaseOf(w, dust.key), "held");
  // CLOAK has no refund floor in this world (no price): held, not refunded
  assert.equal(await phaseOf(w, wrong.key), "held");
  assert.deepEqual(w.signed, []);
  // a held payment is never moved: its sender can still take it back
  assert.equal(w.spent.has(none.nullifier), false);
  assert.equal((await quoteState(w.store, q, w.now())).state, "held");
});

await ok("a name taken before the desk gets to it: refunded, nothing registered", async () => {
  const w = makeWorld();
  const q = await w.quote();
  const p = w.pay(q);
  w.registry.set("duke", "0x00000000000000000000000000000000000000ee");
  await w.run();
  assert.equal(await phaseOf(w, p.key), "refunded");
  assert.equal((await w.store.getPayment(p.key))!.why, "taken");
  assert.deepEqual(w.signed, []);
  // refunded from the fresh note the desk moved it into
  assert.equal(w.sends[0]!.plan.kind, "refund");
  assert.notEqual(w.sends[0]!.from, p.note.commitment);
});

await ok("the registry's price rose past the quote's: refunded rather than paying more", async () => {
  const w = makeWorld();
  const q = await w.quote();
  const p = w.pay(q);
  w.setPrice(101n * E18);
  await w.run();
  assert.equal(await phaseOf(w, p.key), "refunded");
  assert.equal((await w.store.getPayment(p.key))!.why, "price_rose");
});

await ok("a register that reverts is refunded; one that lands is never refunded, even past the window", async () => {
  const w = makeWorld();
  const q1 = await w.quote({ name: "one" });
  const p1 = w.pay(q1);
  await w.run();
  w.mine();
  await w.run();
  w.mine("reverted");
  await w.run();
  assert.equal(await phaseOf(w, p1.key), "refunded");
  assert.equal((await w.store.getPayment(p1.key))!.why, "register_failed");

  const w2 = makeWorld();
  const q2 = await w2.quote({ name: "two" });
  const p2 = w2.pay(q2);
  await w2.run();
  w2.mine();
  await w2.run();
  // the register is still on its way when the 15 minutes run out: no refund while it may land
  w2.tick(NAME_LAND_WINDOW_MS + 60_000);
  await w2.run();
  assert.equal(await phaseOf(w2, p2.key), "registering");
  assert.equal(w2.sends.length, 0);
  w2.mine();
  await w2.run();
  assert.equal(await phaseOf(w2, p2.key), "done");
  assert.equal(w2.sends.filter((s) => s.plan.kind === "refund").length, 0);
});

await ok("a register dropped from the chain is read from the registry before anything is refunded", async () => {
  // dropped and not in the registry: refunded
  const w = makeWorld();
  const q = await w.quote();
  const p = w.pay(q);
  await w.run();
  w.mine();
  await w.run();
  w.mine("drop");
  await w.run();
  assert.equal(await phaseOf(w, p.key), "refunded");
  assert.equal((await w.store.getPayment(p.key))!.why, "register_failed");
  // "dropped" but the name is there for this quote: counted as landed, never refunded
  const w2 = makeWorld();
  const q2 = await w2.quote();
  const p2 = w2.pay(q2);
  await w2.run();
  w2.mine();
  await w2.run();
  w2.mine("drop");
  w2.registry.set("duke", HOLDER);
  await w2.run();
  assert.equal(await phaseOf(w2, p2.key), "done");
  assert.equal(w2.sends.filter((s) => s.plan.kind === "refund").length, 0);
});

await ok("refund timing: a payment not secured within the window, or seen too late to register, goes back", async () => {
  const w = makeWorld();
  const q = await w.quote();
  w.mode.secure = "failed";
  const p = w.pay(q);
  await w.run();
  assert.equal(await phaseOf(w, p.key), "securing");
  w.tick(NAME_LAND_WINDOW_MS);
  await w.run();
  assert.equal(await phaseOf(w, p.key), "refunded");
  assert.equal((await w.store.getPayment(p.key))!.why, "not_secured_in_time");
  // the payer's own note went back to the quote's address
  assert.equal(w.sends[0]!.from, p.note.commitment);

  const w2 = makeWorld();
  const q2 = await w2.quote();
  const p2 = w2.pay(q2);
  w2.mode.secure = "unconfirmed";
  await w2.run();
  // the sweep lands later; by then no registration may start
  w2.tick(13 * 60_000);
  const rec = (await w2.store.getPayment(p2.key))!;
  // the sweep landed after all: the fresh note is in the pool and the payer's note is spent
  w2.seen.add(rec.fresh[0]!.commitment);
  w2.spent.add(p2.nullifier);
  await w2.run();
  assert.equal(await phaseOf(w2, p2.key), "refunded");
  assert.deepEqual(w2.signed, []);
});

await ok("a payment its sender takes back before it is secured: nothing registered, nothing refunded", async () => {
  const w = makeWorld();
  const q = await w.quote();
  const p = w.pay(q);
  // not in the vault's tree yet, so nothing is moved on the first pass
  w.mode.secure = "not_settled";
  await w.run();
  assert.equal(await phaseOf(w, p.key), "securing");
  // its sender spends it back first
  w.spent.add(p.nullifier);
  w.mode.secure = "swept";
  await w.run();
  assert.equal(await phaseOf(w, p.key), "taken_back");
  assert.deepEqual(w.signed, []);
  assert.equal(w.sends.length, 0);
  assert.equal((await quoteState(w.store, q, w.now())).state, "taken_back");
});

await ok("a partner's fee rides in the payout's second note, is posted to the partner and counted once", async () => {
  const w = makeWorld();
  const q = await w.quote({ feeCents: 25 });
  w.pay(q);
  await w.run();
  w.mine();
  await w.run();
  w.mine();
  await w.run();
  const payout = w.sends.find((s) => s.plan.kind === "payout")!;
  assert.equal(payout.plan.pay.wei, 5_100_000n);
  assert.equal(payout.plan.rest?.to, PARTNER_TAG);
  assert.equal(w.memos.length, 2);
  assert.ok(w.memos.some((m) => m.sealed === `to:${PARTNER_TAG}:250000`));
  assert.equal(w.fees.length, 1);
  assert.equal(w.fees[0]!.fee, 250_000n);
  await w.run();
  assert.equal(w.fees.length, 1);
});

await ok("a refund's code that can't be posted is retried until it is: the refund isn't done before", async () => {
  const w = makeWorld();
  const q = await w.quote();
  const p = w.pay(q, { amountWei: "5000000" });
  w.mode.memo = "fail";
  await w.run();
  assert.equal(await phaseOf(w, p.key), "refunding");
  w.mode.memo = "ok";
  await w.run();
  assert.equal(await phaseOf(w, p.key), "refunded");
  assert.equal(w.memos.length, 1);
  assert.equal(w.sends.length, 1);
});

await ok("a post-quantum address: registered to the desk wallet, ML-KEM key added, then handed over", async () => {
  const w = makeWorld({ pq: true });
  const q = await w.quote({ tag: PQ_TAG });
  const p = w.pay(q);
  for (let i = 0; i < 5; i++) {
    await w.run();
    w.mine();
  }
  await w.run();
  assert.deepEqual(w.signed, ["approve", "register", "pq_key", "hand_over"]);
  assert.equal(w.registry.get("duke"), HOLDER);
  assert.equal(await phaseOf(w, p.key), "done");
});

await ok("one run at a time", async () => {
  const w = makeWorld();
  const token = await w.store.lock(1000);
  assert.ok(token);
  const r = await w.run();
  assert.equal(r.ran, false);
  await w.store.unlock(token!);
  assert.equal((await w.run()).ran, true);
});

// ---------------------------------------------------------------- at rest and the partner fee

await ok("notes are sealed at rest, bound to their payment", () => {
  const key = randomBytes(32);
  const note: DeskNote = { secret: h(1), commitment: h(2), amountWei: "5", asset: USDC };
  const sealed = sealNote(note, "99901:0xabc|received", key);
  assert.ok(!sealed.includes(note.secret.slice(2)));
  assert.deepEqual(openNote(sealed, "99901:0xabc|received", key), note);
  assert.throws(() => openNote(sealed, "99901:0xdef|received", key));
  assert.throws(() => openNote(sealed, "99901:0xabc|received", randomBytes(32)));
  assert.equal(sealKeyBytes(key.toString("hex"))?.equals(key), true);
  assert.equal(sealKeyBytes(key.toString("base64"))?.equals(key), true);
  assert.equal(sealKeyBytes("short"), null);
  assert.equal(sealKeyBytes(undefined), null);
});

await ok("a quoted partner fee is accepted at the quote's amount only, in any token", () => {
  const net = getNetwork("elysium-mainnet");
  const partner = { fees: { privatePaymentCents: 25, cashoutBps: 0, depositBps: 0 }, feeTo: { elysium: PARTNER_TAG }, approvedName: "Cloak" };
  const fee = { kind: "private_payment" as const, asset: CLOAK, amount: 625n * E18 };
  assert.ok(net.payMemo, "Elysium has a payment board");
  assert.equal(feeProblem(partner, net, fee, { amount: 625n * E18, usd: 0.25 }), null);
  assert.match(feeProblem(partner, net, fee, { amount: 624n * E18, usd: 0.25 })!, /quote fixed/);
  assert.match(feeProblem({ ...partner, fees: { ...partner.fees, privatePaymentCents: 0 } }, net, fee, { amount: 625n * E18, usd: 0.25 })!, /no fee/);
  // without the quote, a non-stable flat fee is still refused as before
  assert.ok(feeProblem(partner, net, fee) !== null);
});

// ---------------------------------------------------------------- off by default

await ok("off by default: the flag, the routes and the cron answer nothing", async () => {
  delete process.env.NEXT_PUBLIC_NAMES_ANY_CHAIN;
  assert.equal(namesAnyChainOn(), false);
  for (const v of ["1", "true", "ON", " yes "]) {
    process.env.NEXT_PUBLIC_NAMES_ANY_CHAIN = v;
    assert.equal(namesAnyChainOn(), true, v);
  }
  for (const v of ["0", "false", "off", "", "2"]) {
    process.env.NEXT_PUBLIC_NAMES_ANY_CHAIN = v;
    assert.equal(namesAnyChainOn(), false, v);
  }
  delete process.env.NEXT_PUBLIC_NAMES_ANY_CHAIN;
  const route = await import("../src/app/api/names/quote/route");
  const post = await route.POST(new Request("https://www.gloam.trade/api/names/quote", { method: "POST", body: JSON.stringify({ name: "duke" }) }));
  assert.equal(post.status, 404);
  const get = await route.GET(new Request(`https://www.gloam.trade/api/names/quote?id=${newQuoteId()}`));
  assert.equal(get.status, 404);
  const cron = await import("../src/app/api/names/desk/run/route");
  process.env.CRON_SECRET = "selftest-secret";
  const run = await cron.GET(new Request("https://www.gloam.trade/api/names/desk/run", { headers: { authorization: "Bearer selftest-secret" } }));
  assert.deepEqual(await run.json(), { ok: true, off: true });
  const noAuth = await cron.GET(new Request("https://www.gloam.trade/api/names/desk/run"));
  assert.equal(noAuth.status, 401);
  // on, with no secrets: the desk names what is missing and never a value
  process.env.NEXT_PUBLIC_NAMES_ANY_CHAIN = "1";
  const { deskConfig } = await import("../src/lib/namesDeskServer");
  const saved = { ...process.env };
  for (const k of ["GLOAM_NAMES_DESK_RECEIVE_KEY", "GLOAM_NAMES_DESK_WALLET_KEY", "GLOAM_NAMES_DESK_SEAL_KEY", "GLOAM_NAMES_DESK_PAYOUT_TO"]) delete process.env[k];
  const c = deskConfig();
  assert.equal(c.ok, false);
  if (!c.ok) {
    for (const k of ["GLOAM_NAMES_DESK_RECEIVE_KEY", "GLOAM_NAMES_DESK_WALLET_KEY", "GLOAM_NAMES_DESK_SEAL_KEY", "GLOAM_NAMES_DESK_PAYOUT_TO"]) assert.ok(c.missing.includes(k), k);
  }
  const post2 = await route.POST(new Request("https://www.gloam.trade/api/names/quote", { method: "POST", body: "{}" }));
  assert.equal(post2.status, 503);
  Object.assign(process.env, saved);
  delete process.env.NEXT_PUBLIC_NAMES_ANY_CHAIN;
  delete process.env.CRON_SECRET;
});

console.log(`\n${passed} passed`);
