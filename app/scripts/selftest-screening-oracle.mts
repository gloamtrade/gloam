/**
 * Self-test: Chainalysis's on-chain sanctions oracle in server screening
 * (lib/sanctionsOracle, through lib/screeningServer, /api/screen and the relay).
 *
 *  - the kill switch: SCREENING_CHAINALYSIS_ORACLE=0, false, off or no turns it off; on otherwise
 *  - a stubbed oracle that says listed blocks exactly as an OFAC hit does: screenAddresses,
 *    /api/screen (the same neutral line) and the relay's screenCall (403 "screened")
 *  - a stubbed oracle that says clear allows
 *  - a stubbed oracle that hangs, throws or answers something that isn't a bool: the
 *    OFAC snapshot's answer stands (allowed, and an OFAC-listed address still blocked),
 *    within the deadline, logged as gloam_screen_oracle_unavailable without the address,
 *    and not cached
 *  - an OFAC hit never asks the oracle; a Solana address never reaches it
 *  - then one live read through the server's real Ethereum transport: the Ronin
 *    exploiter address is listed, 0x...01 is clear. Skipped with GLOAM_SELFTEST_OFFLINE=1.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-screening-oracle.mts
 * Offline:        GLOAM_SELFTEST_OFFLINE=1 ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-screening-oracle.mts
 */
import assert from "node:assert/strict";
import { getAddress, type Address } from "viem";

const env = process.env as Record<string, string | undefined>;
delete env.CHAINALYSIS_API_KEY;
delete env.SCREENING_CHAINALYSIS_ORACLE;
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
delete env.GLOAM_RPC_URL_1;
env.GLOAM_RATE_LIMIT_KEY = "11".repeat(32);

const {
  CHAINALYSIS_ORACLE_ADDRESS,
  ORACLE_DEADLINE_MS,
  chainalysisOracleEnabled,
  readSanctionsOracle,
  setSanctionsOracleReader,
} = await import("../src/lib/sanctionsOracle");
const { screenAddresses, screenOtherChainAddresses } = await import("../src/lib/screeningServer");
const { SCREEN_BLOCKED_MESSAGE } = await import("../src/lib/screening");
const { GET: screenGet, POST: screenPost } = await import("../src/app/api/screen/route");
const { screenCall } = await import("../src/lib/relay/server");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

// The Ronin bridge exploiter (Lazarus Group): on OFAC's SDN list and named by the oracle.
const RONIN = "0x098B716B8Aaf21512996dC57EB0615e2383E2f96";
const ONE = "0x0000000000000000000000000000000000000001";
const CLEAN = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const SOLANA = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

// Every console.warn line, to see what a miss logs.
const warned: string[] = [];
const warn = console.warn;
console.warn = (...args: unknown[]) => {
  warned.push(args.map(String).join(" "));
};

/** A stub oracle: `answer` decides per address; counts each read. */
function stub(answer: (a: Address) => Promise<boolean>) {
  const asked: string[] = [];
  setSanctionsOracleReader(async (a) => {
    asked.push(a.toLowerCase());
    return answer(a);
  });
  return asked;
}

await test("the oracle is the one on Ethereum mainnet", () => {
  assert.equal(CHAINALYSIS_ORACLE_ADDRESS, "0x40C57923924B5c5c5455c48D93317139ADDaC8fb");
  assert.equal(getAddress(CHAINALYSIS_ORACLE_ADDRESS), CHAINALYSIS_ORACLE_ADDRESS);
});

await test("kill switch: on by default, off for 0, false, off and no", () => {
  assert.equal(chainalysisOracleEnabled({}), true);
  for (const v of ["1", "true", "on", "yes", "", "  "]) assert.equal(chainalysisOracleEnabled({ SCREENING_CHAINALYSIS_ORACLE: v }), true, v);
  for (const v of ["0", "false", "off", "no", " OFF ", "No"]) assert.equal(chainalysisOracleEnabled({ SCREENING_CHAINALYSIS_ORACLE: v }), false, v);
  assert.equal(chainalysisOracleEnabled(), true, "unset in this run");
});

await test("/api/screen GET says the oracle is on and the API key is not set", async () => {
  const json = await (await screenGet()).json();
  assert.equal(json.chainalysisOracle, true);
  assert.equal(json.chainalysis, false);
});

await test("oracle says listed: blocked like an OFAC hit, everywhere", async () => {
  const asked = stub(async (a) => a.toLowerCase() === CLEAN);
  assert.deepEqual(await screenAddresses([getAddress(CLEAN)]), { allowed: false });
  assert.deepEqual(await screenAddresses([OTHER, CLEAN]), { allowed: false });
  assert.deepEqual(await screenAddresses([OTHER]), { allowed: true });
  assert.ok(asked.includes(CLEAN) && asked.includes(OTHER));

  const res = await screenPost(
    new Request("http://localhost/api/screen", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.9" },
      body: JSON.stringify({ addresses: [CLEAN] }),
    })
  );
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.deepEqual(json, { ok: true, allowed: false, message: SCREEN_BLOCKED_MESSAGE });
  assert.equal(JSON.stringify(json).toLowerCase().includes(CLEAN), false);

  const H32 = "0x" + "11".repeat(32);
  const PROOF = "0x" + "22".repeat(256);
  await assert.rejects(
    screenCall({ kind: "unshield", args: [PROOF, H32, H32, OTHER, getAddress(CLEAN), 1n] } as never),
    (e: Error & { code?: string; status?: number }) => e.message === SCREEN_BLOCKED_MESSAGE && e.code === "screened" && e.status === 403
  );
  await screenCall({ kind: "unshield", args: [PROOF, H32, H32, OTHER, OTHER, 1n] } as never);
});

await test("oracle says clear: allowed", async () => {
  stub(async () => false);
  assert.deepEqual(await screenAddresses([CLEAN, OTHER]), { allowed: true });
});

await test("an OFAC hit never asks the oracle, and a Solana address never reaches it", async () => {
  const asked = stub(async () => false);
  assert.deepEqual(await screenAddresses([RONIN]), { allowed: false });
  assert.deepEqual(await screenAddresses([CLEAN, RONIN]), { allowed: false });
  assert.equal(await screenOtherChainAddresses([SOLANA]), true);
  assert.deepEqual(asked, []);
});

await test("answers are cached; a miss is not", async () => {
  const asked = stub(async () => false);
  await screenAddresses([CLEAN]);
  await screenAddresses([CLEAN]);
  assert.equal(asked.length, 1, "a clear answer is kept");
  let fail = true;
  const again = stub(async () => {
    if (fail) throw new Error("rpc down");
    return true;
  });
  assert.deepEqual(await screenAddresses([CLEAN]), { allowed: true }, "a failed read falls back to the snapshot");
  fail = false;
  assert.deepEqual(await screenAddresses([CLEAN]), { allowed: false }, "the next screen asks again");
  assert.equal(again.length, 2);
});

await test("oracle hangs: the snapshot's answer stands within the deadline, logged without the address", async () => {
  warned.length = 0;
  stub(() => new Promise<boolean>(() => {}));
  const t0 = Date.now();
  assert.deepEqual(await screenAddresses([CLEAN]), { allowed: true });
  const took = Date.now() - t0;
  assert.ok(took >= ORACLE_DEADLINE_MS - 50 && took < ORACLE_DEADLINE_MS + 1_500, `waited ${took} ms`);
  assert.deepEqual(await screenAddresses([RONIN]), { allowed: false }, "an OFAC-listed address is still blocked");
  const lines = warned.filter((l) => l.startsWith("gloam_screen_oracle_unavailable"));
  assert.equal(lines.length, 1);
  assert.ok(lines[0]!.includes("OracleTimeout"));
  assert.equal(lines[0]!.toLowerCase().includes(CLEAN.slice(2)), false, "the address is never logged");
});

await test("oracle throws or answers something odd: the snapshot's answer stands", async () => {
  warned.length = 0;
  stub(async () => {
    throw new Error(`rpc down for ${CLEAN}`);
  });
  assert.equal(await readSanctionsOracle(CLEAN), "unavailable");
  assert.deepEqual(await screenAddresses([CLEAN]), { allowed: true });
  stub(async () => "0x01" as unknown as boolean);
  assert.equal(await readSanctionsOracle(CLEAN), "unavailable");
  assert.deepEqual(await screenAddresses([CLEAN]), { allowed: true });
  assert.ok(warned.length >= 4);
  for (const l of warned) assert.equal(l.toLowerCase().includes(CLEAN.slice(2)), false, "the address is never logged");
});

await test("kill switch off: the oracle is never asked", async () => {
  const asked = stub(async () => true);
  env.SCREENING_CHAINALYSIS_ORACLE = "0";
  try {
    assert.deepEqual(await screenAddresses([CLEAN]), { allowed: true });
    assert.deepEqual(await screenAddresses([RONIN]), { allowed: false }, "the OFAC list still blocks");
    assert.equal((await (await screenGet()).json()).chainalysisOracle, false);
  } finally {
    delete env.SCREENING_CHAINALYSIS_ORACLE;
  }
  assert.deepEqual(asked, []);
});

// ---------------------------------------------------------------- live
if (env.GLOAM_SELFTEST_OFFLINE === "1") {
  console.log("skip live oracle read (GLOAM_SELFTEST_OFFLINE=1)");
} else {
  await test("live: the oracle on Ethereum names the Ronin exploiter and not 0x...01", async () => {
    warned.length = 0;
    setSanctionsOracleReader(null);
    // a longer wait than a screen's: this is the check that the real contract, ABI and RPC answer
    assert.equal(await readSanctionsOracle(RONIN, 15_000), "listed", `oracle read: ${warned.join(" | ")}`);
    assert.equal(await readSanctionsOracle(ONE, 15_000), "clear", `oracle read: ${warned.join(" | ")}`);
  });
}

console.warn = warn;
setSanctionsOracleReader(null);
console.log(`\nscreening oracle: ${passed} passed`);
