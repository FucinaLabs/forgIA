import assert from "node:assert/strict";
import {
  access,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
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

  const {
    readEncryptedLogoFile,
    runWithLogoFile,
    writeEncryptedLogoFile,
    pruneLogoFiles,
  } = await import("../../server/lib/file-storage.ts");

  const orgId = "00000000-0000-4000-8000-000000000001";
  const initial = Buffer.from("initial-logo-bytes");
  const updated = Buffer.from("updated-logo-bytes");

  await writeEncryptedLogoFile(orgId, "organization", undefined, initial);

  await assert.rejects(
    runWithLogoFile(
      "organization",
      undefined,
      updated,
      async (writeLogo) => {
        await writeLogo(orgId);
        throw new Error("simulated-409");
      },
      async () => false,
    ),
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
    runWithLogoFile(
      "clients",
      clientId,
      updated,
      async (writeLogo) => {
        await writeLogo(orgId);
        throw new Error("simulated-insert-failure");
      },
      async () => false,
    ),
    /simulated-insert-failure/,
  );
  await assert.rejects(
    access(join(dir, "logos", orgId, "clients", `${clientId}.enc`)),
  );

  assert.deepEqual(await readdir(join(dir, "logos", orgId, "clients")), []);
  // Delete rollback: if persist throws after delete, the previous logo is restored.
  await assert.rejects(
    runWithLogoFile(
      "organization",
      undefined,
      null,
      async (writeLogo) => {
        await writeLogo(orgId);
        throw new Error("simulated-delete-failure");
      },
      async () => false,
    ),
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

  await writeEncryptedLogoFile(orgId, "clients", clientId, initial);
  const clients = join(dir, "logos", orgId, "clients");
  const keep = [clientId + ".enc"];
  for (const acknowledged of [true, false]) {
    let candidate = "";
    await assert.rejects(
      runWithLogoFile(
        "clients",
        clientId,
        updated,
        async (stage) => {
          candidate = (await stage(orgId))!;
          throw new Error("lost acknowledgement");
        },
        async (version) => {
          assert.equal(version, candidate);
          if (!acknowledged) throw new Error("database down");
          return true;
        },
      ),
      /lost acknowledgement/,
    );
    assert.deepEqual(
      await readEncryptedLogoFile(orgId, "clients", clientId, candidate),
      updated,
    );
    await assert.rejects(
      readEncryptedLogoFile(orgId, "clients", orgId, candidate),
    );
    assert.deepEqual(
      await readEncryptedLogoFile(orgId, "clients", clientId),
      initial,
    );
    if (acknowledged) keep.push(candidate + ".enc");
  }
  const link = orgId + ".enc";
  await symlink(join(clients, clientId + ".enc"), join(clients, link));
  const unknown = ".bak-" + clientId;
  await writeFile(join(clients, unknown), initial);
  await pruneLogoFiles(orgId, "clients", new Set(keep));
  assert.deepEqual(
    (await readdir(clients)).sort(),
    [...keep, link, unknown].sort(),
  );
  await symlink(clients, join(dir, "logos", orgId, "projects"));
  await pruneLogoFiles(orgId, "projects", new Set());
  assert.deepEqual(
    (await readdir(clients)).sort(),
    [...keep, link, unknown].sort(),
  );
});
