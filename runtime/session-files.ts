import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { lstat, open, opendir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { IncomingMessage } from "node:http";
import { readJson } from "./contract.ts";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const GRACE_MS = 24 * 60 * 60 * 1000;
const SESSION_MAGIC_V1 = Buffer.from("FGENC1", "ascii");
const SESSION_MAGIC_V2 = Buffer.from("FGENC2", "ascii");
const SESSION_MAGIC_V3 = Buffer.from("FGENC3", "ascii");
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface SessionKeyOptions {
  keyId?: string;
  previousKeys?: Record<string, string>;
}

function deriveSessionKey(
  secret: string,
  sessionKey: string,
  version: "v1" | "v3" = "v1",
): Buffer {
  const info =
    version === "v3" ? "forgia-pi-session-v3" : "forgia-pi-session-v1";
  return Buffer.from(hkdfSync("sha256", secret, sessionKey, info, 32));
}

function sessionAad(
  sessionKey: string,
  sessionEpoch: number,
  keyId?: string,
): Buffer {
  return Buffer.from(
    keyId
      ? `${sessionKey}:${sessionEpoch}:${keyId}`
      : `${sessionKey}:${sessionEpoch}`,
    "utf8",
  );
}

async function syncParentDir(dir: string): Promise<void> {
  const fd = await open(dir, "r").catch(() => null);
  if (fd)
    await fd
      .sync()
      .finally(() => fd.close())
      .catch(() => undefined);
}

export function encryptSessionPayload(
  plaintext: Buffer,
  secret: string,
  sessionKey: string,
  sessionEpoch = 0,
  keyId = "k1",
): Buffer {
  const keyIdBytes = Buffer.from(keyId, "utf8");
  if (keyIdBytes.length < 1 || keyIdBytes.length > 32) {
    throw new Error("session-key-id-invalid");
  }
  const key = deriveSessionKey(secret, sessionKey, "v3");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(sessionAad(sessionKey, sessionEpoch, keyId));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([
    SESSION_MAGIC_V3,
    Buffer.from([keyIdBytes.length]),
    keyIdBytes,
    iv,
    tag,
    encrypted,
  ]);
}

export function decryptSessionPayload(
  payload: Buffer,
  secret: string,
  sessionKey: string,
  sessionEpoch = 0,
  options: SessionKeyOptions = {},
): Buffer {
  const magic = payload.subarray(0, SESSION_MAGIC_V1.length);
  const isV3 = magic.equals(SESSION_MAGIC_V3);
  const isV2 = magic.equals(SESSION_MAGIC_V2);
  const isV1 = magic.equals(SESSION_MAGIC_V1);
  if (!isV3 && !isV2 && !isV1) {
    return payload;
  }
  const baseHeaderLength = SESSION_MAGIC_V1.length + IV_BYTES + TAG_BYTES;
  if (payload.length < baseHeaderLength) {
    throw new Error("session-payload-corrupt");
  }
  const previousKeys = options.previousKeys ?? {};
  const activeKeyId = options.keyId ?? "k1";
  if (isV3) {
    if (payload.length < SESSION_MAGIC_V3.length + 2 + IV_BYTES + TAG_BYTES) {
      throw new Error("session-payload-corrupt");
    }
    const keyIdLen = payload[SESSION_MAGIC_V3.length]!;
    const keyIdStart = SESSION_MAGIC_V3.length + 1;
    const ivStart = keyIdStart + keyIdLen;
    const tagStart = ivStart + IV_BYTES;
    const dataStart = tagStart + TAG_BYTES;
    if (keyIdLen < 1 || keyIdLen > 32 || payload.length < dataStart) {
      throw new Error("session-payload-corrupt");
    }
    const fileKeyId = payload.subarray(keyIdStart, ivStart).toString("utf8");
    const iv = payload.subarray(ivStart, tagStart);
    const tag = payload.subarray(tagStart, dataStart);
    const ciphertext = payload.subarray(dataStart);
    const candidates: string[] = [];
    if (fileKeyId !== activeKeyId && previousKeys[fileKeyId]) {
      candidates.push(previousKeys[fileKeyId]!);
    }
    candidates.push(secret);
    if (previousKeys[fileKeyId]) {
      candidates.push(previousKeys[fileKeyId]!);
    } else {
      candidates.push(...Object.values(previousKeys));
    }
    let lastError: unknown;
    for (const candidate of new Set(candidates)) {
      try {
        const key = deriveSessionKey(candidate, sessionKey, "v3");
        const decipher = createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAAD(sessionAad(sessionKey, sessionEpoch, fileKeyId));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? new Error("session-decrypt-failed");
  }
  const ivStart = SESSION_MAGIC_V1.length;
  const tagStart = ivStart + IV_BYTES;
  const dataStart = tagStart + TAG_BYTES;
  const iv = payload.subarray(ivStart, tagStart);
  const tag = payload.subarray(tagStart, dataStart);
  const ciphertext = payload.subarray(dataStart);
  let lastError: unknown;
  for (const candidate of new Set([secret, ...Object.values(previousKeys)])) {
    try {
      const key = deriveSessionKey(candidate, sessionKey, "v1");
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      if (isV2) {
        decipher.setAAD(sessionAad(sessionKey, sessionEpoch));
      }
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("session-decrypt-failed");
}

export async function readDecryptedSessionFile(
  path: string,
  secret: string | undefined,
  sessionKey: string,
  sessionEpoch = 0,
  options: SessionKeyOptions = {},
): Promise<Buffer | null> {
  try {
    const raw = await readFile(path);
    return secret
      ? decryptSessionPayload(raw, secret, sessionKey, sessionEpoch, options)
      : raw;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

export async function writeEncryptedSessionFile(
  path: string,
  plaintext: Buffer,
  secret: string | undefined,
  sessionKey: string,
  sessionEpoch = 0,
  keyId = "k1",
): Promise<void> {
  const payload = secret
    ? encryptSessionPayload(plaintext, secret, sessionKey, sessionEpoch, keyId)
    : plaintext;
  const tmpPath = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const handle = await open(tmpPath, "w", 0o600);
    try {
      await handle.writeFile(payload);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmpPath, path);
    await syncParentDir(dirname(path));
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
export async function listSessionCandidates(
  root: string,
  after = "",
  now = Date.now(),
) {
  if (after && !uuid.test(after)) throw new Error("cursor-invalid");
  const ids: string[] = [];
  for await (const entry of await opendir(root)) {
    if (!entry.isDirectory() || !uuid.test(entry.name) || entry.name <= after)
      continue;
    const info = await lstat(join(root, entry.name));
    if (now - info.mtimeMs < GRACE_MS) continue;
    ids.push(entry.name);
    ids.sort();
    if (ids.length > 100) ids.pop();
  }
  return { ids, next: ids.length === 100 ? ids[ids.length - 1]! : "" };
}
export async function pruneSessionEpochs(
  root: string,
  id: string,
  epoch: number,
  now = Date.now(),
) {
  if (!uuid.test(id) || !Number.isSafeInteger(epoch) || epoch < 0)
    throw new Error("session-invalid");
  const directory = join(root, id);
  try {
    if (!(await lstat(directory)).isDirectory())
      throw new Error("session-invalid");
    for await (const entry of await opendir(directory)) {
      if (!entry.isFile()) continue;
      // Pi stores one transcript per epoch, implementations one per role.
      const match = entry.name.match(
        /^(?:(?:supervisor|planner|coder|reviewer)-)?epoch-(\d+)\.jsonl(\.[a-f0-9]+\.tmp)?$/,
      );
      if (!match) continue;
      if (!match[2]) {
        if (Number(match[1]) < epoch)
          await rm(join(directory, entry.name), { force: true });
        continue;
      }
      const tmpPath = join(directory, entry.name);
      const info = await lstat(tmpPath).catch(() => null);
      if (info && now - info.mtimeMs >= GRACE_MS) {
        await rm(tmpPath, { force: true });
      }
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
}

type Send = (status: number, body: unknown) => void;
async function releaseOrPrune(
  request: IncomingMessage,
  root: string | undefined,
  id: string,
  prune: boolean,
  release: (id: string) => Promise<void>,
) {
  if (prune) {
    const body = await readJson(request, 1024);
    if (
      !root ||
      !body ||
      typeof body !== "object" ||
      !("epoch" in body) ||
      typeof body.epoch !== "number"
    )
      throw new Error("epoch-invalid");
    await pruneSessionEpochs(root, id, body.epoch);
  } else {
    await release(id);
    if (root) await rm(join(root, id), { recursive: true, force: true });
  }
}
export function createSessionMaintenance(
  root: string | undefined,
  active: ReadonlySet<string>,
  release: (id: string) => Promise<void>,
) {
  const cleaning = new Set<string>();
  return {
    isCleaning: (id: string) => cleaning.has(id),
    async handle(request: IncomingMessage, send: Send): Promise<boolean> {
      const url = new URL(request.url || "/", "http://runtime");
      if (request.method === "GET" && url.pathname === "/sessions") {
        try {
          if (!root) throw new Error("sessions-directory-unavailable");
          send(
            200,
            await listSessionCandidates(
              root,
              url.searchParams.get("after") || "",
            ),
          );
        } catch {
          send(503, { error: "session-inventory-failed" });
        }
        return true;
      }
      const match = url.pathname.match(
        /^\/(release|sessions)\/([a-f0-9-]{36})(\/prune)?$/,
      );
      if (
        request.method !== "POST" ||
        !match ||
        !uuid.test(match[2]!) ||
        (match[1] === "sessions") !== !!match[3]
      )
        return false;
      const id = match[2]!;
      if (active.has(id) || cleaning.has(id)) {
        send(409, { error: "session-busy" });
        return true;
      }
      cleaning.add(id);
      try {
        await releaseOrPrune(request, root, id, !!match[3], release);
        send(200, { ok: true });
      } catch {
        send(503, { error: "session-release-failed" });
      } finally {
        cleaning.delete(id);
      }
      return true;
    },
  };
}
