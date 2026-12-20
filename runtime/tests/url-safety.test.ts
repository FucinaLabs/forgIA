import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import {
  assertPublicUrl,
  fetchPublicUrl,
  readPublicPage,
  isBlockedIp,
  readBoundedText,
} from "../url-safety.ts";

test("isBlockedIp rejects private, loopback, metadata, CGNAT, ULA, and IPv4-mapped addresses", () => {
  for (const blocked of [
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "224.0.0.1",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:7f00:1",
    "0:0:0:0:0:ffff:7f00:0001",
    "0000:0000:0000:0000:0000:0000:0000:0001",
    "0000:0000:0000:0000:0000:0000:0000:0000",
    "::127.0.0.1",
    "64:ff9b::127.0.0.1",
    "64:ff9b::169.254.169.254",
    "::ffff:0:127.0.0.1",
    "64:ff9b:1::1",
    "2002:7f00:0001::1",
    "2001::1",
    "100::1",
    "fec0::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "2001:db8::1",
  ]) {
    assert.equal(isBlockedIp(blocked), true, `expected blocked: ${blocked}`);
  }
  for (const allowed of [
    "1.1.1.1",
    "8.8.8.8",
    "93.184.216.34",
    "2606:2800:220:1:248:1893:25c8:1946",
  ]) {
    assert.equal(isBlockedIp(allowed), false, `expected allowed: ${allowed}`);
  }
});

test("assertPublicUrl rejects credentials, internal hostnames, private literals, and decimal IPv4", async () => {
  for (const raw of [
    "file:///etc/passwd",
    "https://user:pass@93.184.216.34/",
    "http://localhost/",
    "http://sub.localhost/",
    "http://pi-coordinator:4319/health",
    "http://ai-worker:4320/",
    "http://forgia:3000/",
    "http://metadata.google.internal/",
    "http://10.0.0.5/",
    "http://192.168.1.10/",
    "http://172.17.0.1/",
    "http://2130706433/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::1]/",
  ]) {
    await assert.rejects(
      () => assertPublicUrl(raw),
      /url-invalid|url-not-allowed/,
    );
  }
});

test("fetchPublicUrl blocks redirect to loopback and readBoundedText enforces maxBytes", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(302, { Location: "http://127.0.0.1:9/" });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    await assert.rejects(
      () => fetchPublicUrl(`http://127.0.0.1:${port}/`, { method: "GET" }),
      /url-not-allowed/,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const ok = new Response("hello");
  assert.equal(await readBoundedText(ok, 10), "hello");
  const oversized = new Response("a".repeat(20));
  assert.equal(await readBoundedText(oversized, 10), null);
});

test("public page reader releases rejected bodies and stops at the byte limit", async () => {
  const outcomes = [];
  for (const [status, mime] of [
    [503, "text/plain"],
    [200, "image/png"],
    [200, "text/plain"],
  ] as const) {
    let pulls = 0,
      cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++;
          if (pulls > 1) throw new Error("read beyond the byte limit");
          controller.enqueue(new Uint8Array(256 * 1024).fill(97));
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const result = await readPublicPage(
      new Response(body, { status, headers: { "content-type": mime } }),
    );
    outcomes.push({ pulls, cancelled });
    if (pulls) assert.equal(result, "a".repeat(16000));
  }
  assert.deepEqual(outcomes, [
    { pulls: 0, cancelled: true },
    { pulls: 0, cancelled: true },
    { pulls: 1, cancelled: true },
  ]);
  const html = await readPublicPage(
    new Response("<head><script>hidden</script></head><b>visible</b>", {
      headers: { "content-type": "text/html" },
    }),
  );
  assert.equal(html, "visible");
});
