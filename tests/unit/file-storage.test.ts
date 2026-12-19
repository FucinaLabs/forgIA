import assert from "node:assert/strict";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("runWithLogoFile restores previous logo on rollback and deletes new logo when none existed", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forgia-logo-rollback-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.DATABASE_URL = "postgresql://forgia:test@127.0.0.1:5432/forgia";
  process.env.BETTER_AUTH_SECRET = "s".repeat(40);
  process.env.FORGIA_BOOTSTRAP_TOKEN = "b".repeat(40);
  process.env.FORGIA_FILES_DIR = dir;

  const { readEncryptedLogoFile, runWithLogoFile, writeEncryptedLogoFile } =
    await import("../../server/lib/file-storage.ts");

  const orgId = "00000000-0000-4000-8000-000000000001";
  const initial = Buffer.from("initial-logo-bytes");
  const updated = Buffer.from("updated-logo-bytes");

  await writeEncryptedLogoFile(orgId, "organization", undefined, initial);

  await assert.rejects(
    runWithLogoFile("organization", undefined, updated, async (writeLogo) => {
      await writeLogo(orgId);
      throw new Error("simulated-409");
    }),
    /simulated-409/,
  );

  const preserved = await readEncryptedLogoFile(
    orgId,
    "organization",
    undefined,
  );
  assert.deepEqual(preserved, initial);

  const leftover = await readdir(join(dir, "logos", orgId));
  assert.deepEqual(leftover, ["organization.enc"]);

  const clientId = "00000000-0000-4000-8000-000000000010";
  await assert.rejects(
    runWithLogoFile("clients", clientId, updated, async (writeLogo) => {
      await writeLogo(orgId);
      throw new Error("simulated-insert-failure");
    }),
    /simulated-insert-failure/,
  );
  await assert.rejects(
    access(join(dir, "logos", orgId, "clients", `${clientId}.enc`)),
  );

  // Delete rollback: if persist throws after delete, the previous logo is restored.
  await assert.rejects(
    runWithLogoFile("organization", undefined, null, async (writeLogo) => {
      await writeLogo(orgId);
      throw new Error("simulated-delete-failure");
    }),
    /simulated-delete-failure/,
  );
  assert.deepEqual(
    await readEncryptedLogoFile(orgId, "organization", undefined),
    initial,
  );
  assert.deepEqual((await readdir(join(dir, "logos", orgId))).sort(), [
    "clients",
    "organization.enc",
  ]);
});
