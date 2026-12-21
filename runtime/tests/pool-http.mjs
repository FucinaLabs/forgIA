import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function oauthProbe(base, headers, until) {
  const endpoint = base + "/auth";
  const provider = "openai-codex";
  const auth = async (payload, status = 200) => {
    const response = await fetch(endpoint, {
      headers,
      method: "POST",
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(6000),
    });
    assert.equal(response.status, status);
    const data = await response.json();
    if (status !== 200) assert.deepEqual(data, { error: "auth-failed" });
    return data;
  };
  assert.equal(
    (await fetch(endpoint, { method: "POST", body: "{}" })).status,
    401,
  );
  const start = async () => {
    const { id } = await auth({ action: "start", provider });
    let step;
    await until(async () => {
      const state = await auth({ action: "poll", id });
      assert.equal(state.credential, undefined);
      if (!state.prompt) return false;
      assert.equal(state.code, "TEST-CODE");
      assert.equal(state.url, "https://example.test/authorize");
      step = state.prompt.id;
      return true;
    });
    return { id, step };
  };
  const [first, other] = await Promise.all([start(), start()]);
  await auth(
    { action: "answer", id: first.id, step: other.step, answer: "confirm" },
    502,
  );
  assert.deepEqual(await auth({ action: "cancel", id: other.id }), {
    ok: true,
  });
  await auth({ action: "poll", id: other.id }, 502);
  await auth({ action: "answer", ...other, answer: "confirm" }, 502);
  await auth({ action: "answer", ...first, answer: "confirm" });
  const poll = { action: "poll", id: first.id };
  let result;
  await until(async () => {
    result = await auth(poll);
    return result.state === "complete";
  });
  assert.ok(result.models.length);
  assert.equal(result.credential.access, "fixture-access");
  await auth({ action: "answer", ...first, answer: "confirm" }, 502);
  const resolve = (credential) =>
    auth({ action: "resolve", provider, credential });
  const fresh = await resolve(result.credential);
  assert.equal(fresh.credential.refresh, "fixture-refresh");
  const rotated = await resolve({ ...result.credential, expires: 0 });
  assert.equal(rotated.credential.refresh, "rotated-refresh");
  assert.equal(rotated.credential.access, "rotated-access");
  assert.ok(rotated.credential.expires > Date.now());
  await auth({ action: "cancel", id: first.id });
  await auth(poll, 502);
  const denied = await start();
  await auth({ action: "answer", ...denied, answer: "deny" });
  await until(async () => {
    const state = await auth({ action: "poll", id: denied.id });
    assert.equal(state.credential, undefined);
    return state.state === "failed";
  });
  await auth({ action: "cancel", id: denied.id });
  await auth({ action: "poll", id: randomUUID() }, 502);
}
