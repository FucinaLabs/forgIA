import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { integrationExec } from "./integration-container";
import { makeKey } from "../../gateway/proofs";
import { registrar } from "../../gateway/registrar";
import { trust, type Binding } from "../../shared/schemas/gateway";
import { load, save } from "../../runner/identity";

export function compose(...args: string[]) {
  const project = process.env.FORGIA_TEST_PROJECT!;
  assert.match(project, /^forgia-identity-test-[a-f0-9-]{36}$/);
  return execFileSync(
    "docker",
    [
      "compose",
      "--env-file",
      "/dev/null",
      "--project-directory",
      ".",
      "-p",
      project,
      "-f",
      "tests/compose/integration.yaml",
      "-f",
      "tests/compose/gateway.yaml",
      ...(process.env.FORGIA_TEST_EDGE === "1"
        ? ["-f", "tests/compose/gateway-edge.yaml"]
        : []),
      ...args,
    ],
    { maxBuffer: 24 * 1024 * 1024, timeout: 30000, encoding: "utf8" },
  );
}
export async function provision(org: string, actor: string, canary: string) {
  const root = await mkdtemp(join(tmpdir(), "gw-")),
    keys = join(root, "keys"),
    state = join(root, "s");
  const logs: string[] = [];
  const issuer = await makeKey();
  const registry = registrar(
    join(root, "registrar.db"),
    issuer.key,
    issuer.public,
  );
  const args = ["gateway/forgia-gateway.ts", "--state", state, "--keys", keys];
  const env = process.env.FORGIA_COVERAGE_DIR
    ? {
        FORGIA_COVERAGE_DIR: process.env.FORGIA_COVERAGE_DIR,
        NODE_OPTIONS:
          "--import=" +
          new URL("../../scripts/instrumentation/snapshot.mjs", import.meta.url)
            .href,
      }
    : {};
  function run(action: string) {
    execFileSync(process.execPath, [...args, "--action", action], {
      env,
      timeout: 10000,
      stdio: "pipe",
    });
  }
  let checks = 0;
  const provider = createServer(async (req, res) => {
    let value = "";
    for await (const part of req) value += part;
    checks++;
    res.writeHead(req.url === "/verify" && value === canary ? 204 : 403);
    // Simulate an unsafe upstream diagnostic. It must not reach the platform.
    res.end(value);
  });
  let child: ChildProcess | undefined;
  async function stop() {
    if (child && child.exitCode == null && child.signalCode == null) {
      const closed = once(child, "close");
      child.kill("SIGTERM");
      await closed;
    }
    child = undefined;
  }
  async function cleanup() {
    await stop();
    provider.close();
    registry.close();
    await rm(root, { recursive: true, force: true });
  }
  try {
    run("initialize");
    assert.throws(() => run("initialize"));
    const publicKeys = (await load(join(state, "public.json"))) as Pick<
      Binding,
      "signing" | "transport"
    >;
    const grant: Binding = {
      v: 1,
      organization: org,
      gateway: randomUUID(),
      domain: randomUUID(),
      epoch: 1,
      ...publicKeys,
      expires: Date.now() + 600000,
    };
    const approval = {
      admin: actor,
      verifiedAt: Date.now(),
      mfa: true,
      allowReplacement: false,
      organization: grant.organization,
      scope: grant.domain,
    };
    const application = registry.begin(approval, "register", grant);
    await save(join(state, "request.json"), application);
    run("prove");
    await registry.approve(
      approval,
      application,
      String(await load(join(state, "proof.json"))),
    );
    const pinned = trust.parse(registry.directory());
    const publish = () =>
      writeFile(
        ".data/git-test/directory.json",
        JSON.stringify(registry.directory()),
        { mode: 0o644 },
      );
    await publish();
    const edge = process.env.FORGIA_TEST_EDGE === "1";
    const socket = compose(
      "port",
      edge ? "edge" : "forgia",
      edge ? "443" : "4343",
    ).trim();
    assert.match(socket, /^127\.0\.0\.1:[0-9]+$/);
    const ca = integrationExec("forgia", [
      "cat",
      "/var/lib/forgia/runner-ca/authority/ca.pem",
    ]).toString();
    const origin = "https://localhost:" + socket.split(":")[1];
    await save(join(state, "settings.json"), {
      directory: pinned,
      domain: grant.domain,
      ca,
      origin,
      destination: "workshop",
    });
    run("provision");
    provider.listen(join(state, "sensor.sock"));
    await once(provider, "listening");
    return {
      pinned,
      grant,
      checks: () => checks,
      logs,
      stop,
      cleanup,
      origin,
      ca,
      start() {
        assert.equal(child, undefined);
        child = spawn(process.execPath, args, {
          env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        for (const stream of [child.stdout, child.stderr])
          stream!.on("data", (chunk) => logs.push(chunk.toString()));
      },
      async revoke() {
        registry.revoke(approval, grant.domain);
        await publish();
      },
      async sealed() {
        return !(await readFile(join(state, "custody.db"))).includes(canary);
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
