import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { restoreFixture } from "./restore-fixture.mjs";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

// Only synthetic data. Each cluster gets a fresh filesystem, credentials
// and random loopback port. No Compose project or host directory is mounted.
const databaseName = "forgia_restore_fixture";
const generateKey = () => randomBytes(32).toString("hex");
const checksum = (bytes) => createHash("sha256").update(bytes).digest("hex");
const docker = (args, options = {}) =>
  execFileSync("docker", args, {
    timeout: 30000,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
async function withCluster(run) {
  const password = generateKey();
  const id = docker(
    [
      "run",
      "--rm",
      "--detach",
      "--cpus=1",
      "--memory=384m",
      "--memory-swap=384m",
      "--pids-limit=96",
      "--tmpfs",
      "/var/lib/postgresql/data:rw,size=240m",
      "-e",
      "POSTGRES_DB=" + databaseName,
      "-e",
      "POSTGRES_USER=forgia",
      "-e",
      "POSTGRES_PASSWORD",
      "-p",
      "127.0.0.1::5432",
      "postgres:17-bookworm",
      "-c",
      "shared_buffers=24MB",
      "-c",
      "max_wal_size=96MB",
      "-c",
      "min_wal_size=32MB",
    ],
    { env: { ...process.env, POSTGRES_PASSWORD: password }, timeout: 180000 },
  )
    .toString()
    .trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  try {
    const endpoint = docker(["port", id, "5432/tcp"]).toString().trim();
    assert.match(endpoint, /^127\.0\.0\.1:\d+$/);
    for (let i = 0; ; i++) {
      try {
        docker(
          [
            "exec",
            id,
            "pg_isready",
            "-h",
            "127.0.0.1",
            "-U",
            "forgia",
            "-d",
            databaseName,
          ],
          { stdio: "ignore" },
        );
        break;
      } catch (error) {
        if (i >= 60) throw error;
        await delay(250);
      }
    }
    await run(
      id,
      `postgresql://forgia:${password}@${endpoint}/${databaseName}`,
    );
  } finally {
    docker(["stop", "-t", "5", id]);
  }
}

async function drill() {
  const root = await mkdtemp(join(tmpdir(), "forgia-restore-"));
  const source = join(root, "source"),
    restored = join(root, "restored");
  const authSecret = generateKey(),
    sessionSecret = generateKey(),
    dataKey = generateKey(),
    rotatedKey = generateKey(),
    rotatedSession = generateKey();
  // New process per pass so cached config and database pools cannot be reused.
  const pass = (mode, url, folder) => {
    const rotating = mode === "rotate" || mode === "retired";
    execFileSync(
      process.execPath,
      ["--import", "tsx", import.meta.filename, "--fixture", mode],
      {
        stdio: "inherit",
        timeout: 60000,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          TMPDIR: root,
          NODE_OPTIONS: "--max-old-space-size=512",
          DR_FIXTURE_DATABASE: url,
          DR_VOLUME: folder,
          FORGIA_FILES_DIR: join(folder, "files"),
          FORGIA_IMPL_WORKSPACES_DIR: join(folder, "workspaces"),
          BETTER_AUTH_SECRET: mode === "wrong" ? generateKey() : authSecret,
          SESSION_KEY:
            mode === "wrong"
              ? generateKey()
              : rotating
                ? rotatedSession
                : sessionSecret,
          FORGIA_ENCRYPTION_KEY_ID: rotating ? "k2" : "k1",
          FORGIA_ENCRYPTION_KEY:
            mode === "wrong" ? generateKey() : rotating ? rotatedKey : dataKey,
          FORGIA_REPOSITORY_HMAC_KEY: authSecret,
          ...(mode === "rotate"
            ? {
                FORGIA_ENCRYPTION_KEYS: JSON.stringify({ k1: dataKey }),
                DR_PRIOR_SESSION_KEY: sessionSecret,
              }
            : {}),
          FORGIA_BOOTSTRAP_TOKEN: generateKey(),
          FORGIA_IMPL_SCHEDULER_ENABLED: "false",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      },
    );
  };
  try {
    await Promise.all([mkdir(source), mkdir(restored)]);
    const dump = join(root, "fixture.dump"),
      archive = join(root, "data.tar");
    await withCluster(async (id, url) => {
      pass("source", url, source);
      await writeFile(
        dump,
        docker(["exec", id, "pg_dump", "-U", "forgia", "-Fc", databaseName]),
        { mode: 0o600 },
      );
      execFileSync("tar", ["-C", source, "-cf", archive, "."]);
    });
    const hashes = await Promise.all(
      [dump, archive].map(async (path) => checksum(await readFile(path))),
    );
    await rm(source, { recursive: true });
    await withCluster(async (id, url) => {
      const [dbBytes, fsBytes] = await Promise.all([
        readFile(dump),
        readFile(archive),
      ]);
      assert.deepEqual([checksum(dbBytes), checksum(fsBytes)], hashes);
      docker(
        [
          "exec",
          "-i",
          id,
          "pg_restore",
          "-U",
          "forgia",
          "--no-owner",
          "--exit-on-error",
          "--single-transaction",
          "-d",
          databaseName,
        ],
        { input: dbBytes },
      );
      execFileSync("tar", ["-C", restored, "-xpf", "-"], { input: fsBytes });
      pass("wrong", url, restored);
      pass("restore", url, restored);
      pass("rotate", url, restored);
      pass("retired", url, restored);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === "--fixture")
  await restoreFixture(process.argv[3], databaseName);
else await drill();
