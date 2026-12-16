import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import {
  lstat,
  opendir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { readJson } from "./contract.ts";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const GRACE_MS = 24 * 60 * 60 * 1000;
const SESSION_MAGIC = Buffer.from("FGENC1", "ascii");
const IV_BYTES = 12;
const TAG_BYTES = 16;

function deriveSessionKey(secret: string, sessionKey: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", secret, sessionKey, "forgia-pi-session-v1", 32),
  );
}

export function encryptSessionPayload(
  plaintext: Buffer,
  secret: string,
  sessionKey: string,
): Buffer {
  const key = deriveSessionKey(secret, sessionKey);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([SESSION_MAGIC, iv, tag, encrypted]);
}

export function decryptSessionPayload(
  payload: Buffer,
  secret: string,
  sessionKey: string,
): Buffer {
  if (
    payload.length < SESSION_MAGIC.length + IV_BYTES + TAG_BYTES ||
    !payload.subarray(0, SESSION_MAGIC.length).equals(SESSION_MAGIC)
  ) {
    return payload;
  }
  const key = deriveSessionKey(secret, sessionKey);
  const ivStart = SESSION_MAGIC.length;
  const tagStart = ivStart + IV_BYTES;
  const dataStart = tagStart + TAG_BYTES;
  const iv = payload.subarray(ivStart, tagStart);
  const tag = payload.subarray(tagStart, dataStart);
  const ciphertext = payload.subarray(dataStart);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export async function readDecryptedSessionFile(
  path: string,
  secret: string | undefined,
  sessionKey: string,
): Promise<Buffer | null> {
  try {
    const raw = await readFile(path);
    return secret ? decryptSessionPayload(raw, secret, sessionKey) : raw;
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
): Promise<void> {
  const payload = secret
    ? encryptSessionPayload(plaintext, secret, sessionKey)
    : plaintext;
  const tmpPath = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmpPath, payload, { mode: 0o600 });
  await rename(tmpPath, path);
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
) {
  if (!uuid.test(id) || !Number.isSafeInteger(epoch) || epoch < 0)
    throw new Error("session-invalid");
  const directory = join(root, id);
  try {
    if (!(await lstat(directory)).isDirectory())
      throw new Error("session-invalid");
    for await (const entry of await opendir(directory)) {
      const match = entry.name.match(/^epoch-(\d+)\.jsonl$/);
      if (entry.isFile() && match && Number(match[1]) < epoch)
        await rm(join(directory, entry.name), { force: true });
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
