/**
 * Self-test: the hosted MCP (app/mcp/route) counts every JSON-RPC message a
 * request carries against its per-minute limit, and takes at most 10 in one.
 *
 * Before, the limit counted HTTP requests: one POST could carry an array of
 * 100 tool calls (the MCP SDK takes batches) and count as one, so each IP got
 * 100 times the work the limit was set for.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-mcp-batch.mts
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
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

const { POST } = await import("../src/app/mcp/route");

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  (globalThis as { __gloamMcpRate?: Map<string, unknown> }).__gloamMcpRate?.clear();
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const call = (ip: string, body: unknown) =>
  POST(
    new Request("https://www.gloam.trade/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    }),
  );
const list = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/list" });
const batch = (n: number) => Array.from({ length: n }, (_, i) => list(i + 1));

await test("one message is answered", async () => {
  const res = await call("198.51.100.10", list(1));
  assert.equal(res.status, 200);
});

await test("a batch of 100 tool calls is refused", async () => {
  const res = await call("198.51.100.11", batch(100));
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as { error: { message: string } }).error.message, /at most 10 messages/);
});

await test("each message in a batch counts against the minute's 120", async () => {
  const ip = "198.51.100.12";
  for (let i = 0; i < 12; i++) assert.notEqual((await call(ip, batch(10))).status, 429, `batch ${i + 1} of 12 fits`);
  const res = await call(ip, batch(10));
  assert.equal(res.status, 429, "the 13th batch is over 120 messages");
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  assert.equal((await call("198.51.100.13", batch(10))).status === 429, false, "another IP is not held");
});

console.log(`selftest-mcp-batch: ${passed} passed`);
