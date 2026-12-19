import { test } from "node:test";
import assert from "node:assert/strict";
import { createAuthService, memoryRuntime } from "../auth.ts";
import {
  aiLoginStateSchema,
  oauthCredentialSchema,
} from "../../shared/schemas/ai.ts";

// Real Pi runtime/store, synthetic provider auth: no calls to an account service.
const fake = async (...args: Parameters<typeof memoryRuntime>) => {
  const context = await memoryRuntime(...args);
  const provider = context.runtime.getProvider(args[0] || "openai-codex")!;
  context.runtime.registerNativeProvider({
    ...provider,
    refreshModels: undefined,
    auth: {
      oauth: {
        name: "Fixture OAuth",
        isSubscription: true,
        async login(interaction) {
          interaction.notify({
            type: "device_code",
            userCode: "TEST-CODE",
            verificationUri: "https://example.test/authorize",
          });
          const answer = await interaction.prompt({
            type: "text",
            message: "Fixture confirmation",
          });
          if (answer !== "confirm") throw new Error("denied");
          return {
            type: "oauth",
            access: "fixture-access",
            refresh: "fixture-refresh",
            expires: Date.now() + 3600000,
          };
        },
        async refresh(value) {
          return {
            ...value,
            access: "rotated-access",
            refresh: "rotated-refresh",
            expires: Date.now() + 3600000,
          };
        },
        async toAuth(value) {
          return { apiKey: value.access };
        },
      },
    },
  });
  return context;
};
test("OAuth login prompts, secret result, cancellation and rotated credentials", async () => {
  const auth = createAuthService(fake);
  try {
    const started = aiLoginStateSchema.parse(
      await auth.request({ action: "start", provider: "openai-codex" }),
    );
    let state: ReturnType<typeof aiLoginStateSchema.parse> | undefined;
    for (let i = 0; i < 100; i++) {
      state = aiLoginStateSchema.parse(
        await auth.request({ action: "poll", id: started.id }),
      );
      if (state.prompt) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(state?.code, "TEST-CODE");
    assert.ok(state?.prompt);
    await assert.rejects(
      auth.request({
        action: "answer",
        id: started.id,
        step: crypto.randomUUID(),
        answer: "confirm",
      }),
    );
    await auth.request({
      action: "answer",
      id: started.id,
      step: state.prompt.id,
      answer: "confirm",
    });
    let result: unknown;
    for (let i = 0; i < 100; i++) {
      result = await auth.request({ action: "poll", id: started.id });
      if ((result as { state: string }).state === "complete") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const internal = result as { credential: unknown; models: unknown[] };
    assert.equal(
      oauthCredentialSchema.parse(internal.credential).access,
      "fixture-access",
    );
    assert.ok(internal.models.length);
    await auth.request({ action: "cancel", id: started.id });
    await assert.rejects(auth.request({ action: "poll", id: started.id }));
    const refreshed = (await auth.request({
      action: "resolve",
      provider: "openai-codex",
      credential: {
        type: "oauth",
        access: "expired",
        refresh: "old",
        expires: 0,
      },
    })) as { credential: unknown };
    assert.equal(
      oauthCredentialSchema.parse(refreshed.credential).refresh,
      "rotated-refresh",
    );
    const pending = aiLoginStateSchema.parse(
      await auth.request({ action: "start", provider: "anthropic" }),
    );
    await auth.request({ action: "cancel", id: pending.id });
  } finally {
    auth.stop();
  }
});

test("createBearerAuthorizer supports FORGIA_PI_TOKEN_PREVIOUS rotation and rejects short previous tokens", async (t) => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createBearerAuthorizer } = await import("../contract.ts");

  const dir = await mkdtemp(join(tmpdir(), "forgia-bearer-auth-"));
  const tokenFile = join(dir, "token");
  const prevFile = process.env.FORGIA_PI_TOKEN_FILE;
  const prevOld = process.env.FORGIA_PI_TOKEN_PREVIOUS;
  t.after(async () => {
    if (prevFile === undefined) delete process.env.FORGIA_PI_TOKEN_FILE;
    else process.env.FORGIA_PI_TOKEN_FILE = prevFile;
    if (prevOld === undefined) delete process.env.FORGIA_PI_TOKEN_PREVIOUS;
    else process.env.FORGIA_PI_TOKEN_PREVIOUS = prevOld;
    await rm(dir, { recursive: true, force: true });
  });

  const current = "c".repeat(40);
  const previous = "p".repeat(40);
  await writeFile(tokenFile, `${current}\n`, "utf8");
  process.env.FORGIA_PI_TOKEN_FILE = tokenFile;
  process.env.FORGIA_PI_TOKEN_PREVIOUS = previous;

  const authorize = await createBearerAuthorizer();
  assert.equal(authorize(`Bearer ${current}`), true);
  assert.equal(authorize(`Bearer ${previous}`), true);
  assert.equal(authorize(`Bearer ${"x".repeat(40)}`), false);
  assert.equal(authorize(undefined), false);

  process.env.FORGIA_PI_TOKEN_PREVIOUS = "too-short";
  await assert.rejects(
    () => createBearerAuthorizer(),
    /runtime-previous-token-invalid/,
  );
});
