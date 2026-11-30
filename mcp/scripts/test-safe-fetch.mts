// gloam_fetch_paid's address guard: every spelling of a private address is refused,
// public addresses still pass, and the guarded fetch never reaches a local service.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { guardedFetch, isPrivateAddress, publicUrlProblem } from "../src/safeFetch.ts";
import { readTextCapped } from "../src/guardCall.ts";

const PRIVATE = [
  "127.0.0.1",
  "10.1.2.3",
  "169.254.169.254",
  "::",
  "::1",
  "::ffff:127.0.0.1",
  "::ffff:7f00:1",
  "0:0:0:0:0:ffff:7f00:1",
  "0000:0000:0000:0000:0000:ffff:7f00:0001",
  "::ffff:a9fe:a9fe",
  "0:0:0:0:0:ffff:a9fe:a9fe",
  "::ffff:0:7f00:1",
  "::7f00:1",
  "::127.0.0.1",
  "64:ff9b::7f00:1",
  "64:ff9b::a9fe:a9fe",
  "64:ff9b:1::1",
  "2002:7f00:1::",
  "2002:a9fe:a9fe::1",
  "2001:0:4136:e378:8000:63bf:3fff:fdd2",
  "fc00::1",
  "fd12:3456::1",
  "fe80::1",
  "fe80::1%lo0",
  "fec0::1",
  "ff02::1",
  "not-an-ip",
  "1::2::3",
];

const PUBLIC = ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8", "::ffff:808:808", "64:ff9b::808:808", "2002:808:808::1"];

test("private and local addresses are refused in every spelling", () => {
  for (const ip of PRIVATE) assert.equal(isPrivateAddress(ip), true, ip);
});

test("public addresses still pass", () => {
  for (const ip of PUBLIC) assert.equal(isPrivateAddress(ip), false, ip);
});

test("URLs naming a local address are refused, including the hex mapped form", async () => {
  for (const url of [
    "http://[::ffff:7f00:1]:8098/",
    "http://[::ffff:127.0.0.1]:8098/",
    "http://[0:0:0:0:0:ffff:a9fe:a9fe]/latest/meta-data/",
    "http://[64:ff9b::a9fe:a9fe]/",
    "http://2130706433/",
    "http://0x7f.1/",
  ]) {
    assert.match((await publicUrlProblem(url)) ?? "", /private or local address/, url);
  }
});

test("the guarded fetch never reaches a local service", async () => {
  const server = http.createServer((_req, res) => res.end("LOCAL-SERVICE-REACHED"));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  try {
    const fetchGuarded = guardedFetch({});
    for (const host of ["[::ffff:7f00:1]", "[::ffff:127.0.0.1]", "[0:0:0:0:0:ffff:7f00:1]", "127.0.0.1"]) {
      await assert.rejects(fetchGuarded(`http://${host}:${port}/`), /private or local address/, host);
    }
  } finally {
    server.close();
  }
});

test("a redirect to another origin never carries the payment, a cookie or a POST body on", async () => {
  const seen: { method?: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
  const other = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method, headers: req.headers, body });
      res.end("other");
    });
  });
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
  const otherPort = (other.address() as AddressInfo).port;
  const paid = http.createServer((req, res) => {
    const code = req.url === "/see-other" ? 303 : req.url === "/moved" ? 302 : 307;
    res.writeHead(code, { location: `http://127.0.0.1:${otherPort}/landed` }).end();
  });
  await new Promise<void>((r) => paid.listen(0, "127.0.0.1", r));
  const paidPort = (paid.address() as AddressInfo).port;
  try {
    // Local servers stand in for two public sites, so the address guard is lifted here.
    const f = guardedFetch({ GLOAM_FETCH_ALLOW_PRIVATE: "1" });
    const headers = {
      "x-payment": "secret-x402",
      authorization: "Payment secret-mpp",
      cookie: "session=1",
      "payment-credential": "secret-custom",
      "content-type": "application/json",
      accept: "application/json",
    };
    for (const path of ["/see-other", "/moved", "/kept"]) {
      seen.length = 0;
      const res = await f(`http://127.0.0.1:${paidPort}${path}`, { method: "POST", headers, body: '{"a":1}' });
      assert.equal(await res.text(), "other");
      const hit = seen[0]!;
      for (const name of ["x-payment", "authorization", "cookie", "payment-credential"]) {
        assert.equal(hit.headers[name], undefined, `${path}: ${name} stays behind`);
      }
      assert.equal(hit.headers.accept, "application/json", `${path}: plain headers go on`);
      if (path === "/kept") {
        assert.equal(hit.method, "POST", "a 307 keeps the method and body");
        assert.equal(hit.body, '{"a":1}');
      } else {
        assert.equal(hit.method, "GET", `${path}: becomes a GET`);
        assert.equal(hit.body, "", `${path}: without the body`);
      }
    }
  } finally {
    paid.close();
    other.close();
  }
});

test("a paid endpoint's answer is read only up to its cap, so a body that inflates can't fill memory (30 November review)", async () => {
  const chunk = new Uint8Array(64 * 1024).fill(65);
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(c) {
      pulled++;
      c.enqueue(chunk);
    },
  });
  const r = await readTextCapped(new Response(endless), 256 * 1024);
  assert.equal(r.cut, true);
  assert.equal(r.text.length, 256 * 1024);
  assert.ok(pulled <= 6, `stopped reading near the cap (${pulled} chunks)`);
  const small = await readTextCapped(new Response("hello"), 256 * 1024);
  assert.deepEqual(small, { text: "hello", cut: false });
  assert.deepEqual(await readTextCapped(new Response(null), 10), { text: "", cut: false });
});
