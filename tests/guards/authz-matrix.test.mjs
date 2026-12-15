import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const apiRoot = join(root, "server/api");

async function listRoutes(baseDir, dir = baseDir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await listRoutes(baseDir, full, out);
    else if (entry.name.endsWith(".ts"))
      out.push(relative(baseDir, full).replace(/\\/g, "/"));
  }
  return out.sort();
}

function detectPolicy(source) {
  if (source.includes("requireInstallationAdmin(")) return "installation-admin";
  if (source.includes("requireAdmin(")) return "company-admin";
  if (source.includes("requireGlobalCapability(")) return "capability";
  if (source.includes("requireMember(")) return "member";
  return null;
}

async function validateAuthzMatrix(targetApiRoot, matrix) {
  const routes = await listRoutes(targetApiRoot);

  const missingFromMatrix = routes.filter((r) => !(r in matrix));
  assert.deepEqual(
    missingFromMatrix,
    [],
    `Routes missing from tests/fixtures/authz-matrix.json: ${missingFromMatrix.join(", ")}`,
  );

  const staleInMatrix = Object.keys(matrix).filter((r) => !routes.includes(r));
  assert.deepEqual(
    staleInMatrix,
    [],
    `Stale routes in tests/fixtures/authz-matrix.json: ${staleInMatrix.join(", ")}`,
  );

  for (const route of routes) {
    const entry = matrix[route];
    const source = await readFile(join(targetApiRoot, route), "utf8");
    const detected = detectPolicy(source);

    if (
      ["installation-admin", "company-admin", "capability", "member"].includes(
        entry.policy,
      )
    ) {
      assert.equal(
        detected,
        entry.policy,
        `Route ${route} expected ${entry.policy} gate in source`,
      );
    } else if (entry.policy === "delegated") {
      const targetPath = resolve(
        dirname(join(targetApiRoot, route)),
        `${entry.target}.ts`,
      );
      assert.ok(
        existsSync(targetPath),
        `Delegated target missing for ${route}: ${entry.target}`,
      );
      const targetSource = await readFile(targetPath, "utf8");
      assert.ok(
        detectPolicy(targetSource) ||
          targetSource.includes("createOrganization(") ||
          targetSource.includes("requireGlobalCapability("),
        `Delegated target for ${route} has no recognizable authorization check`,
      );
    } else if (entry.policy === "delegated-domain") {
      assert.ok(
        source.includes(`${entry.symbol}(`),
        `Route ${route} must call ${entry.symbol}()`,
      );
    } else if (entry.policy === "bootstrap-token") {
      assert.ok(
        source.includes("bootstrapToken"),
        `Route ${route} must validate bootstrapToken`,
      );
    } else if (entry.policy === "raw-session-admin") {
      assert.ok(
        source.includes("rawSession("),
        `Route ${route} must inspect rawSession`,
      );
    } else if (entry.policy === "recovery-rate-limited") {
      assert.ok(
        source.includes("limited("),
        `Route ${route} must enforce rate limiting`,
      );
    } else if (
      [
        "public",
        "auth-handler",
        "invitation-token",
        "session-optional",
        "oauth-callback-session",
      ].includes(entry.policy)
    ) {
      assert.ok(source.length > 0);
    } else {
      assert.fail(`Unknown authz policy '${entry.policy}' for ${route}`);
    }
  }
}

test("Every server API route declares an explicit authorization policy in authz-matrix.json", async () => {
  const matrix = JSON.parse(
    await readFile(join(root, "tests/fixtures/authz-matrix.json"), "utf8"),
  );
  await validateAuthzMatrix(apiRoot, matrix);

  const runtimeMatrix = JSON.parse(
    await readFile(
      join(root, "tests/fixtures/authz-runtime-matrix.json"),
      "utf8",
    ),
  );
  assert.ok(Array.isArray(runtimeMatrix) && runtimeMatrix.length > 0);
  for (const row of runtimeMatrix) {
    assert.ok(["GET", "POST", "PATCH", "PUT", "DELETE"].includes(row.method));
    assert.ok(typeof row.path === "string" && row.path.startsWith("/api/"));
    assert.ok(Object.keys(row.expected || {}).length > 0);
    for (const actor of Object.keys(row.expected)) {
      assert.ok(["anonymous", "stale", "member", "admin"].includes(actor));
      assert.equal(typeof row.expected[actor], "number");
    }
  }
});

test("Authz matrix guard rejects missing, stale, mismatched, and broken delegated routes", async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), "forgia-authz-guard-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const fixtureApi = join(fixture, "server/api");
  await mkdir(join(fixtureApi, "projects"), { recursive: true });
  await writeFile(
    join(fixtureApi, "projects/list.get.ts"),
    "export default defineEventHandler(async (event) => { await requireMember(event); });\n",
  );

  await assert.rejects(
    validateAuthzMatrix(fixtureApi, {}),
    /Routes missing from/,
  );
  await assert.rejects(
    validateAuthzMatrix(fixtureApi, {
      "projects/list.get.ts": { policy: "member" },
      "projects/deleted.get.ts": { policy: "member" },
    }),
    /Stale routes/,
  );
  await assert.rejects(
    validateAuthzMatrix(fixtureApi, {
      "projects/list.get.ts": { policy: "company-admin" },
    }),
    /expected company-admin gate/,
  );
  await writeFile(
    join(fixtureApi, "projects/alias.get.ts"),
    'export { default } from "./missing";\n',
  );
  await assert.rejects(
    validateAuthzMatrix(fixtureApi, {
      "projects/list.get.ts": { policy: "member" },
      "projects/alias.get.ts": { policy: "delegated", target: "./missing" },
    }),
    /Delegated target missing/,
  );
});
