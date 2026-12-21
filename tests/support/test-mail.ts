import assert from "node:assert/strict";
import { integrationExec } from "./integration-container";
const base = process.env.FORGIA_TEST_URL!;
export const tokenOf = (link: string) =>
  new URLSearchParams(new URL(link).hash.slice(1)).get("token")!;
export function mailLinks(address: string) {
  const messages: { from: string; to: string; raw: string }[] = JSON.parse(
    integrationExec("forgia", [
      "node",
      "-e",
      "fetch('http://smtp:8025/messages').then(r=>r.text()).then(body=>process.stdout.write(body))",
    ]).toString(),
  );
  return messages
    .filter((m) => m.to === address)
    .map((m) => {
      assert.equal(m.from, "system@example.test");
      const [head, ...parts] = m.raw.split("\r\n\r\n");
      const raw = parts.join("\r\n\r\n");
      const body = /encoding: base64/i.test(head!)
        ? Buffer.from(raw, "base64").toString()
        : raw
            .replace(/=\r?\n/g, "")
            .replace(/=([A-F0-9]{2})/g, (_, hex) =>
              String.fromCharCode(parseInt(hex, 16)),
            );
      const link = body.match(/https?:\/\/\S+/)?.[0];
      assert.ok(link && new URL(link).origin === base && tokenOf(link));
      return link;
    });
}
