import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { test } from "node:test";
import {
  mkdtemp,
  mkdir,
  readdir,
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

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("no-port"));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

test("worker-server cleans stale temp dirs on startup and after aborted turn", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgia-ws-test-"));
  const tempRoot = join(root, "tmp");
  const reposDir = join(root, "repos");
  const sessionsDir = join(root, "sessions");
  const tokenFile = join(root, "token");
  const token = "t".repeat(40);
  await mkdir(tempRoot, { recursive: true });
  await mkdir(reposDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(tokenFile, token);
  await mkdir(join(tempRoot, "forgia-session-stale"));
  await mkdir(join(tempRoot, "forgia-turn-stale"));

  const port = await freePort();
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "..", "worker-server.ts")],
    {
      env: {
        ...process.env,
        TMPDIR: tempRoot,
        FORGIA_WORKER_PORT: String(port),
        FORGIA_PI_TOKEN_FILE: tokenFile,
        FORGIA_REPOS_DIR: reposDir,
        FORGIA_SESSIONS_DIR: sessionsDir,
        FORGIA_PI_FIXTURE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  t.after(async () => {
    child.kill("SIGKILL");
    await rm(root, { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.ok) break;
    } catch {
      /* waiting for startup */
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  const afterStartup = await readdir(tempRoot);
  assert.deepEqual(
    afterStartup.filter(
      (n) => n.startsWith("forgia-session-") || n.startsWith("forgia-turn-"),
    ),
    [],
  );

  const controller = new AbortController();
  const req = fetch(`${baseUrl}/turn`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({}),
    signal: controller.signal,
  }).catch(() => undefined);
  controller.abort();
  await req;
  await new Promise((r) => setTimeout(r, 150));

  const afterAbort = await readdir(tempRoot);
  assert.deepEqual(
    afterAbort.filter(
      (n) => n.startsWith("forgia-session-") || n.startsWith("forgia-turn-"),
    ),
    [],
  );
});
