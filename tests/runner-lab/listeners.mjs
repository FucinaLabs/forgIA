import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";

export const fetchLocal = async (host, port = 8080) =>
  (
    await fetch("http://" + host + ":" + port, {
      signal: AbortSignal.timeout(800),
    })
  ).text();
export async function checkListeners(filtered = false) {
  for (const host of [
    "192.0.2.1",
    "2001:db8::1",
    "192.0.2.2",
    "169.254.169.254",
    "fd00:ec2::254",
  ]) {
    const server = createServer((req, res) => res.end("fixture")).listen(
      8080,
      host,
    );
    await once(server, "listening");
    try {
      const request = fetchLocal(host.includes(":") ? "[" + host + "]" : host);
      if (filtered && !["192.0.2.1", "2001:db8::1"].includes(host))
        await assert.rejects(request);
      else assert.equal(await request, "fixture");
    } finally {
      server.close();
    }
  }
}
