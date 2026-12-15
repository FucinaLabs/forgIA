import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

test("Query cache is private to each SSR request and transfers only opted-in reads", async (t) => {
  const previous = {
    defineNuxtPlugin: globalThis.defineNuxtPlugin,
    useState: globalThis.useState,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.defineNuxtPlugin = (plugin) => plugin;
  const source = await readFile(
    new URL("../../app/plugins/vue-query.ts", import.meta.url),
    "utf8",
  );
  // Reproduce Nuxt's compile-time server flag on the actual plugin. Resolve its
  // package import before loading the in-memory compiled module.
  const compiled = ts
    .transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ESNext,
      },
    })
    .outputText.replace(
      '"@tanstack/vue-query"',
      JSON.stringify(import.meta.resolve("@tanstack/vue-query")),
    );
  async function load(server) {
    return (
      await import(
        `data:text/javascript;base64,${Buffer.from(compiled.replaceAll("import.meta.server", String(server))).toString("base64")}`
      )
    ).default;
  }
  const serverPlugin = await load(true);
  const browserPlugin = await load(false);
  function request(plugin = serverPlugin, transfer = null) {
    const states = new Map();
    const hooks = new Map();
    globalThis.useState = (key, initialize) => {
      if (!states.has(key))
        states.set(key, {
          value: key === "vue-query" && transfer ? transfer : initialize(),
        });
      return states.get(key);
    };
    const result = plugin({
      vueApp: { use() {} },
      hook: (name, callback) => hooks.set(name, callback),
    });
    const client = result.provide.queryClient;
    t.after(() => client.clear());
    return { client, states, hooks };
  }
  const first = request();
  const second = request();
  assert.notEqual(first.client, second.client);
  first.client.setQueryData(["private", "company-a:person-a"], {
    name: "Fixture A",
  });
  assert.equal(
    second.client.getQueryData(["private", "company-a:person-a"]),
    undefined,
  );
  await first.client.fetchQuery({
    queryKey: ["visible"],
    queryFn: async () => ({ name: "Fixture A" }),
    meta: { ssr: true },
  });
  await first.client.fetchQuery({
    queryKey: ["local-only"],
    queryFn: async () => ({ token: "fixture-only-secret" }),
  });
  await first.client
    .fetchQuery({
      queryKey: ["failed"],
      queryFn: () => {
        throw new Error("fixture");
      },
      meta: { ssr: true },
    })
    .catch(() => undefined);
  const mutation = first.client.getMutationCache().build(first.client, {
    mutationFn: async () => ({ token: "fixture-result" }),
  });
  await mutation.execute({ password: "fixture-variable" });
  first.hooks.get("app:rendered")();
  const transfer = first.states.get("vue-query").value;
  assert.deepEqual(
    transfer.queries.map((query) => query.queryKey),
    [["visible"]],
  );
  assert.deepEqual(transfer.mutations, []);
  assert.equal(JSON.stringify(transfer).includes("fixture-only-secret"), false);
  assert.equal(JSON.stringify(transfer).includes("fixture-variable"), false);
  assert.equal(JSON.stringify(transfer).includes("fixture-result"), false);
  const browser = request(browserPlugin, transfer);
  assert.deepEqual(browser.client.getQueryData(["visible"]), {
    name: "Fixture A",
  });
  assert.equal(browser.client.getQueryData(["local-only"]), undefined);
  assert.equal(browser.states.get("vue-query").value, null);
  const options = first.client.getDefaultOptions();
  assert.equal(options.queries.retry, false);
  assert.equal(options.queries.refetchOnWindowFocus, false);
  assert.equal(options.queries.refetchOnReconnect, false);
  assert.equal(options.mutations.retry, false);
  assert.equal(options.mutations.networkMode, "always");
  assert.equal(options.mutations.gcTime, 0);
});
