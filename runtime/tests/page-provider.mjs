// The real fetch_url tool receives the exact link found in the Pi transcript.
// Neither DNS nor the HTTP transport may leave this test process.
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createFixtureAssistantMessage } from "../worker-helpers.ts";

dns.lookup = async (host) => {
  assert.equal(host, "pages.example.test");
  return [{ address: "93.184.216.34", family: 4 }];
};
syncBuiltinESMExports();
const requests = [];
globalThis.fetch = async (href, options) => {
  const url = new URL(href);
  assert.equal(url.origin, "https://pages.example.test");
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "manual");
  assert.equal(options.method, "GET");
  assert.ok(options.signal);
  requests.push(url.pathname);
  switch (url.pathname) {
    case "/ticket":
      return new Response(null, {
        status: 302,
        headers: { location: "/article" },
      });
    case "/article":
      return new Response("<p>Testo pubblico</p><script>hidden</script>", {
        headers: { "content-type": "text/html" },
      });
    case "/answer":
      return new Response("a".repeat(280000) + "hidden");
    case "/project":
      return new Response("binary", {
        headers: { "content-type": "image/png" },
      });
    case "/org":
      return new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/denied" },
      });
    case "/unavailable":
      return new Response("hidden", { status: 503 });
    case "/loop":
      return new Response(null, {
        status: 302,
        headers: { location: "/loop" },
      });
    default:
      throw new Error("unexpected-page");
  }
};
export function fixtureStream(model, context) {
  const stream = createAssistantMessageEventStream();
  const last = context.messages.at(-1);
  const result = last.role === "toolResult";
  const href = JSON.stringify(context.messages).match(
    /https?:\/\/(?:pages\.example\.test|127\.0\.0\.1)\/[a-z]+/,
  )?.[0];
  assert.ok(href);
  const content = result
    ? [
        {
          type: "text",
          text: JSON.stringify({
            failed: !!last.isError,
            requests,
            text: last.content[0].text.slice(0, 100),
            length: last.content[0].text.length,
          }),
        },
      ]
    : [
        {
          type: "toolCall",
          id: "page",
          name: "fetch_url",
          arguments: { url: href },
        },
      ];
  const reason = result ? "stop" : "toolUse";
  const message = createFixtureAssistantMessage(model, content, reason);
  stream.push({ type: "start", partial: message });
  if (result)
    stream.push({
      type: "text_delta",
      contentIndex: 0,
      delta: content[0].text,
      partial: message,
    });
  stream.push({ type: "done", reason, message });
  stream.end(message);
  return stream;
}
