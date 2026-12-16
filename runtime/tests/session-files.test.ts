import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdtemp,
  mkdir,
  writeFile,
  utimes,
  access,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decryptSessionPayload,
  encryptSessionPayload,
  listSessionCandidates,
  pruneSessionEpochs,
  readDecryptedSessionFile,
  writeEncryptedSessionFile,
} from "../session-files.ts";

test("Session inventory has a grace period and pruning retains the current epoch", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgia-sessions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const oldId = "00000000-0000-4000-8000-000000000001";
  const newId = "00000000-0000-4000-8000-000000000002";
  const linkId = "00000000-0000-4000-8000-000000000003";
  for (const id of [oldId, newId]) {
    await mkdir(join(root, id));
    for (const epoch of [0, 1, 2])
      await writeFile(join(root, id, `epoch-${epoch}.jsonl`), "session");
  }
  await symlink(join(root, oldId), join(root, linkId));
  const old = new Date(Date.now() - 3 * 86400000);
  await utimes(join(root, oldId), old, old);
  assert.deepEqual((await listSessionCandidates(root)).ids, [oldId]);
  await assert.rejects(pruneSessionEpochs(root, linkId, 2), /session-invalid/);
  await assert.rejects(
    pruneSessionEpochs(root, "../escape", 2),
    /session-invalid/,
  );
  await pruneSessionEpochs(root, oldId, 1);
  await assert.rejects(access(join(root, oldId, "epoch-0.jsonl")));
  await access(join(root, oldId, "epoch-1.jsonl"));
  await access(join(root, oldId, "epoch-2.jsonl"));
  await access(join(root, newId, "epoch-0.jsonl"));
});

test("Session files encrypt and decrypt with installation secret and sessionKey", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgia-session-enc-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "epoch-0.jsonl");
  const secret = "test-runtime-secret";
  const sessionKey = "00000000-0000-4000-8000-000000000010";
  const plaintext = Buffer.from('{"type":"session","id":"1"}\n', "utf8");

  await writeEncryptedSessionFile(file, plaintext, secret, sessionKey);
  const decrypted = await readDecryptedSessionFile(file, secret, sessionKey);
  assert.deepEqual(decrypted, plaintext);

  const encrypted = encryptSessionPayload(plaintext, secret, sessionKey);
  assert.notDeepEqual(encrypted, plaintext);
  assert.throws(() =>
    decryptSessionPayload(
      encrypted,
      secret,
      "00000000-0000-4000-8000-000000000011",
    ),
  );
  assert.throws(() =>
    decryptSessionPayload(encrypted, "wrong-secret", sessionKey),
  );

  const legacyFile = join(root, "legacy.jsonl");
  await writeFile(legacyFile, plaintext);
  assert.deepEqual(
    await readDecryptedSessionFile(legacyFile, secret, sessionKey),
    plaintext,
  );
});
