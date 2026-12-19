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
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { configureOrganizationMigrations } from "../../server/domains/organizations/schema.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

async function walkTs(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "tests") continue;
      await walkTs(full, out);
    } else if (entry.name.endsWith(".ts")) {
      // Private test overlay (runtime/docker.ts) is only present in staged dev runs.
      if (entry.name === "docker.ts" && dir.endsWith("runtime")) continue;
      out.push(full);
    }
  }
  return out;
}

async function validateMigrations(migrationsDir, configureFn) {
  const files = (await readdir(migrationsDir))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  assert.ok(files.length > 0, "Expected SQL migrations");

  files.forEach((file, index) => {
    const expectedPrefix = String(index + 1).padStart(3, "0") + "_";
    assert.ok(
      file.startsWith(expectedPrefix),
      `Migration ${file} must start with ${expectedPrefix}`,
    );
  });

  const loaded = await Promise.all(
    files.map(async (name) => ({
      name,
      sql: await readFile(join(migrationsDir, name), "utf8"),
    })),
  );
  configureFn(loaded);
}

async function findUndocumentedEnvVars(targetRoot) {
  const envExample = await readFile(join(targetRoot, ".env.example"), "utf8");
  const compose = await readFile(join(targetRoot, "compose.yaml"), "utf8");
  const declared = new Set([
    ...[...envExample.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]),
    ...[...compose.matchAll(/^\s+([A-Z0-9_]+):/gm)].map((m) => m[1]),
  ]);

  const internalAllowlist = new Set([
    "NODE_ENV",
    "PATH",
    "VITEST",
    "NUXT_PUBLIC_DIAGNOSTICS_ENABLED",
    "FORGIA_PI_FIXTURE",
    "FORGIA_PI_CONCURRENCY",
    "FORGIA_SKILLS_DIR",
    "FORGIA_WORKER_PORT",
    "FORGIA_IMPL_WORKER_HOST",
    "FORGIA_IMPL_WORKER_PORT",
    "FORGIA_IMPL_COORDINATOR_PORT",
    "FORGIA_JIRA_TEST_FIXTURE",
  ]);

  const files = [
    ...(await walkTs(join(targetRoot, "server"))),
    ...(await walkTs(join(targetRoot, "runtime"))),
  ];
  const undocumented = [];
  for (const file of files) {
    const content = await readFile(file, "utf8");
    for (const match of content.matchAll(/process\.env\.([A-Z0-9_]+)/g)) {
      const name = match[1];
      if (!declared.has(name) && !internalAllowlist.has(name)) {
        undocumented.push(`${name} (${file})`);
      }
    }
  }
  return undocumented;
}

test("SQL migrations are sequentially numbered and classified in configureOrganizationMigrations()", async () => {
  await validateMigrations(
    join(root, "server/database/migrations"),
    configureOrganizationMigrations,
  );
});

test("Environment variables used by server and runtime are documented in .env.example or compose.yaml", async () => {
  const undocumented = await findUndocumentedEnvVars(root);
  assert.deepEqual(
    undocumented,
    [],
    `Undocumented environment variables: ${undocumented.join(", ")}`,
  );
});

test("Migration and environment guards reject gaps, unclassified migrations, and undocumented env vars", async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), "forgia-env-mig-guard-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));

  const migrationsDir = join(fixture, "migrations");
  await mkdir(migrationsDir, { recursive: true });
  await writeFile(join(migrationsDir, "001_identity.sql"), "SELECT 1;\n");
  await writeFile(join(migrationsDir, "003_gap.sql"), "SELECT 1;\n");
  await assert.rejects(
    validateMigrations(migrationsDir, () => {}),
    /must start with 002_/,
  );

  await rm(join(migrationsDir, "003_gap.sql"));
  await writeFile(
    join(migrationsDir, "002_unclassified_fixture.sql"),
    "SELECT 1;\n",
  );
  await assert.rejects(
    validateMigrations(migrationsDir, configureOrganizationMigrations),
    /Declare the scope/,
  );

  await mkdir(join(fixture, "server"), { recursive: true });
  await writeFile(join(fixture, ".env.example"), "FORGIA_PORT=3000\n");
  await writeFile(join(fixture, "compose.yaml"), "services:\n");
  await writeFile(
    join(fixture, "server/example.ts"),
    "export const v = process.env.FORGIA_UNDOCUMENTED_SECRET;\n",
  );
  const undocumented = await findUndocumentedEnvVars(fixture);
  assert.equal(undocumented.length, 1);
  assert.match(undocumented[0], /^FORGIA_UNDOCUMENTED_SECRET/);
});

async function findMediaColumnsInNewMigrations(migrationsDir) {
  const files = (await readdir(migrationsDir))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const violations = [];
  for (const name of files) {
    const num = Number(name.slice(0, 3));
    if (!Number.isFinite(num) || num < 53) continue;
    const sql = await readFile(join(migrationsDir, name), "utf8");
    for (const match of sql.matchAll(/\b([a-z_][a-z0-9_]*)\s+bytea\b/gi)) {
      const column = match[1].toLowerCase();
      if (!column.endsWith("_encrypted")) {
        violations.push(`${name}: ${column} bytea`);
      }
    }
  }
  return violations;
}

async function findMediaDbWrites(serverDir) {
  const files = await walkTs(serverDir);
  const violations = [];
  const mediaTables = [
    "forgia_interview_attachment",
    "forgia_organization_photo",
    "forgia_client_photo",
    "forgia_project_photo",
  ];
  for (const file of files) {
    const source = await readFile(file, "utf8");
    for (const table of mediaTables) {
      if (!source.includes(table)) continue;
      for (const match of source.matchAll(
        new RegExp(
          `(?:INSERT\\s+INTO\\s+${table}[^;]*?\\([^)]*\\b(?:content|text_content)\\b[^)]*\\)\\s*VALUES\\s*\\([^;]+?\\)|UPDATE\\s+${table}\\s+SET\\s+[^;]*?\\bcontent\\s*=\\s*\\$)`,
          "gi",
        ),
      )) {
        const snippet = match[0];
        if (
          /INSERT\s+INTO/i.test(snippet) &&
          !/VALUES\s*\([^)]*,\s*NULL\s*,/i.test(snippet)
        ) {
          violations.push(`${table} insert in ${file}`);
        } else if (/UPDATE/i.test(snippet)) {
          violations.push(`${table} update in ${file}`);
        }
      }
    }
  }
  return violations;
}

test("Database never stores raw media or files in new migrations or domain writes", async (t) => {
  const migrationViolations = await findMediaColumnsInNewMigrations(
    join(root, "server/database/migrations"),
  );
  assert.deepEqual(migrationViolations, []);

  const writeViolations = await findMediaDbWrites(join(root, "server/domains"));
  assert.deepEqual(writeViolations, []);

  const fixture = await mkdtemp(join(tmpdir(), "forgia-no-media-db-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  await mkdir(join(fixture, "migrations"), { recursive: true });
  await writeFile(
    join(fixture, "migrations/053_bad_media.sql"),
    "CREATE TABLE bad_file (id uuid PRIMARY KEY, photo bytea);\n",
  );
  assert.equal(
    (await findMediaColumnsInNewMigrations(join(fixture, "migrations"))).length,
    1,
  );

  await mkdir(join(fixture, "server"), { recursive: true });
  await writeFile(
    join(fixture, "server/bad.ts"),
    'db.query("INSERT INTO forgia_client_photo(client_id,content) VALUES($1,$2)", [id, buf]);\n',
  );
  assert.equal((await findMediaDbWrites(join(fixture, "server"))).length, 1);
});
