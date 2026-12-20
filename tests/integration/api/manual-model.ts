import type { APIRequestContext } from "@playwright/test";
import assert from "node:assert/strict";
import type { AiConnection } from "../../../shared/schemas/ai";

export async function verifyManualModel(
  actor: APIRequestContext,
  interviews: string,
  connectionId: string,
) {
  const provider = "openai-compatible",
    baseUrl = "https://compatible.invalid/v1",
    model = "fixture-manual";
  const command = async (data: Record<string, unknown>) => {
    const response = await actor.post("/api/ai", {
      data: { provider, ...data },
    });
    assert.equal(response.status(), 200);
  };
  const connection = async () => {
    const response = await actor.get("/api/ai");
    assert.equal(response.status(), 200);
    const { items }: { items: AiConnection[] } = await response.json();
    const row = items.find((item) => item.provider === provider);
    assert.ok(row);
    assert.doesNotMatch(
      JSON.stringify(row),
      /fixture-rotated|credential|apiKey/,
    );
    return row;
  };
  const ref = ({ instanceId, revision }: AiConnection) => ({
    instanceId,
    revision,
  });
  const configure = async () =>
    command({
      action: "configure",
      ...ref(await connection()),
      model,
      isDefault: true,
    });
  const create = async (account: AiConnection, id = model) =>
    actor.post(interviews, {
      data: {
        connectionId,
        topic: "Manual models",
        ai: { provider, model: id, ...ref(account) },
      },
    });
  await command({ action: "connectKey", apiKey: "", baseUrl });
  try {
    await configure();
    const oldTab = await connection();
    await command({ action: "disconnect", ...ref(oldTab) });
    await command({
      action: "connectKey",
      apiKey: "",
      baseUrl: "https://replacement.invalid/v1",
    });
    await configure();
    const replacement = await connection();
    assert.equal(oldTab.revision, replacement.revision);
    assert.equal((await create(oldTab)).status(), 409);
    assert.notEqual(oldTab.instanceId, replacement.instanceId);
    for (const change of [
      { action: "configure", model: "different", isDefault: false },
      { action: "disconnect" },
    ]) {
      const stale = await actor.post("/api/ai", {
        data: { provider, ...ref(oldTab), ...change },
      });
      assert.equal(stale.status(), 409);
    }
    assert.deepEqual(await connection(), replacement);
    await command({ action: "connectKey", apiKey: "", baseUrl });
    await configure();
    const previous = await connection();
    await command({
      action: "connectKey",
      apiKey: "fixture-rotated",
      baseUrl: baseUrl + "/",
    });
    const current = await connection();
    assert.equal(current.model, model);
    assert.equal(current.isDefault, true);
    assert.deepEqual(current.models, []);
    assert.equal(current.revision, previous.revision + 1);
    assert.equal((await create(previous)).status(), 409);
    assert.equal((await create(current, "not-configured")).status(), 400);
    const result = await create(current);
    assert.equal(result.status(), 200);
    const interview = await result.json();
    assert.equal(interview.model, model);
    assert.equal(interview.provider, provider);
    assert.ok(
      (
        await actor.post(`${interviews}/${interview.id}`, {
          data: { action: "delete", revision: interview.revision },
        })
      ).ok(),
    );
    // The fixture only replies after both discoveries have started.
    const rotations = await Promise.all(
      ["a", "b"].map((key) =>
        actor.post("/api/ai", {
          data: {
            action: "connectKey",
            provider,
            apiKey: "fixture-parallel-" + key,
            baseUrl,
          },
        }),
      ),
    );
    assert.deepEqual(rotations.map((r) => r.status()).sort(), [200, 409]);
    assert.equal((await connection()).revision, current.revision + 1);
    await command({
      action: "connectKey",
      apiKey: "fixture-new-catalog",
      baseUrl,
    });
    const changed = await connection();
    assert.equal(changed.model, "");
    assert.equal(changed.isDefault, false);
    assert.equal((await create(changed)).status(), 400);
    await command({ action: "connectKey", apiKey: "", baseUrl });
    await configure();
    await command({
      action: "connectKey",
      apiKey: "",
      baseUrl: "https://other.invalid/v1",
    });
    const moved = await connection();
    assert.equal(moved.model, "");
    assert.equal(moved.isDefault, false);
  } finally {
    await command({
      action: "disconnect",
      ...ref(await connection()),
    });
  }
}
