import { randomUUID } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { getConfig } from "./config";
import { decryptBytes, encryptBytes } from "./encryption";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertUuid(value: string, label: string) {
  if (!UUID_RE.test(value)) throw new Error(`Invalid ${label}`);
}

export function storageFilePath(segments: string[]): string {
  return join(getConfig().filesDir, ...segments);
}

async function fsyncDirectory(dir: string): Promise<void> {
  const handle = await open(dir, "r").catch(() => null);
  if (!handle) return;
  try {
    await handle.sync().catch(() => undefined);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function writeFileDurable(path: string, data: Buffer): Promise<void> {
  const handle = await open(path, "w", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function prepareEncryptedStaging(
  segments: string[],
  purpose: string,
  aad: string,
  payload: Buffer,
): Promise<{ target: string; parent: string; staging: string }> {
  const target = storageFilePath(segments);
  const parent = dirname(target);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const encrypted = encryptBytes(payload, purpose, aad);
  const staging = join(parent, `.tmp-${randomUUID()}`);
  await writeFileDurable(staging, encrypted);
  return { target, parent, staging };
}

export async function writeEncryptedStorageFile(
  segments: string[],
  purpose: string,
  aad: string,
  payload: Buffer,
): Promise<void> {
  let staging = "";
  try {
    const prepared = await prepareEncryptedStaging(
      segments,
      purpose,
      aad,
      payload,
    );
    staging = prepared.staging;
    await rename(prepared.staging, prepared.target);
    await fsyncDirectory(prepared.parent);
  } catch (error) {
    if (staging) await rm(staging, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function replaceEncryptedStorageFileWithBackup(
  segments: string[],
  purpose: string,
  aad: string,
  payload: Buffer,
): Promise<{ backupPath: string | null }> {
  let staging = "";
  let backupPath: string | null = null;
  try {
    const prepared = await prepareEncryptedStaging(
      segments,
      purpose,
      aad,
      payload,
    );
    staging = prepared.staging;
    const backup = join(prepared.parent, `.bak-${randomUUID()}`);
    try {
      await copyFile(prepared.target, backup);
      await chmod(backup, 0o600).catch(() => undefined);
      backupPath = backup;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      )) {
        throw error;
      }
    }
    await rename(prepared.staging, prepared.target);
    await fsyncDirectory(prepared.parent);
    return { backupPath };
  } catch (error) {
    if (staging) await rm(staging, { force: true }).catch(() => undefined);
    if (backupPath)
      await rm(backupPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function backupAndDeleteStorageFile(
  segments: string[],
): Promise<{ backupPath: string | null }> {
  const target = storageFilePath(segments);
  const parent = dirname(target);
  const backup = join(parent, `.bak-${randomUUID()}`);
  let backupPath: string | null = null;
  try {
    await copyFile(target, backup);
    await chmod(backup, 0o600).catch(() => undefined);
    backupPath = backup;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { backupPath: null };
    }
    throw error;
  }
  await rm(target, { force: true });
  await fsyncDirectory(parent);
  return { backupPath };
}

async function restoreOrDeleteStorageFile(
  segments: string[],
  backupPath: string | null,
): Promise<void> {
  const target = storageFilePath(segments);
  if (backupPath) {
    await rename(backupPath, target).catch(() => undefined);
    await fsyncDirectory(dirname(target));
  } else {
    await rm(target, { force: true }).catch(() => undefined);
  }
}

export async function readEncryptedStorageFile(
  segments: string[],
  purpose: string,
  aad: string,
): Promise<Buffer> {
  const encrypted = await readFile(storageFilePath(segments));
  return decryptBytes(encrypted, purpose, aad);
}

export async function deleteStorageFile(segments: string[]): Promise<void> {
  await rm(storageFilePath(segments), { force: true }).catch(() => undefined);
}

export async function deleteStorageDir(segments: string[]): Promise<void> {
  await rm(storageFilePath(segments), { recursive: true, force: true }).catch(
    () => undefined,
  );
}

function logoSegments(
  companyId: string,
  kind: "organization" | "clients" | "projects",
  resourceId?: string,
) {
  assertUuid(companyId, "companyId");
  if (kind === "organization") {
    if (!resourceId) return ["logos", companyId, "organization.enc"];
    assertUuid(resourceId, "logoVersion");
    return ["logos", companyId, `organization-${resourceId}.enc`];
  }
  assertUuid(resourceId || "", "resourceId");
  return ["logos", companyId, kind, `${resourceId}.enc`];
}

function logoAad(
  companyId: string,
  kind: "organization" | "clients" | "projects",
  resourceId?: string,
) {
  return kind === "organization" && !resourceId
    ? `${companyId}:organization`
    : `${companyId}:${kind}:${resourceId}`;
}

export function writeEncryptedLogoFile(
  companyId: string,
  kind: "organization" | "clients" | "projects",
  resourceId: string | undefined,
  payload: Buffer,
) {
  return writeEncryptedStorageFile(
    logoSegments(companyId, kind, resourceId),
    "resource-logo",
    logoAad(companyId, kind, resourceId),
    payload,
  );
}

export function readEncryptedLogoFile(
  companyId: string,
  kind: "organization" | "clients" | "projects",
  resourceId?: string,
) {
  return readEncryptedStorageFile(
    logoSegments(companyId, kind, resourceId),
    "resource-logo",
    logoAad(companyId, kind, resourceId),
  );
}

export function deleteEncryptedLogoFile(
  companyId: string,
  kind: "organization" | "clients" | "projects",
  resourceId?: string,
) {
  return deleteStorageFile(logoSegments(companyId, kind, resourceId));
}

export async function resolveLogoContent(
  companyId: string,
  kind: "organization" | "clients" | "projects",
  resourceId: string | undefined,
  row: { storedOnDisk: boolean; content: Buffer | null } | undefined,
  onError?: (error: unknown) => void,
): Promise<Buffer | null> {
  if (!row) return null;
  if (row.storedOnDisk) {
    return readEncryptedLogoFile(companyId, kind, resourceId).catch((error) => {
      onError?.(error);
      return null;
    });
  }
  return row.content;
}

export async function runWithLogoFile(
  kind: "organization" | "clients" | "projects",
  resourceId: string | undefined,
  content: Buffer | null,
  persist: (writeLogo: (companyId: string) => Promise<void>) => Promise<string>,
): Promise<{ ok: true }> {
  let mutated: { segments: string[]; backupPath: string | null } | undefined;
  try {
    await persist(async (company) => {
      const segments = logoSegments(company, kind, resourceId);
      if (content) {
        const { backupPath } = await replaceEncryptedStorageFileWithBackup(
          segments,
          "resource-logo",
          logoAad(company, kind, resourceId),
          content,
        );
        mutated = { segments, backupPath };
      } else {
        const { backupPath } = await backupAndDeleteStorageFile(segments);
        mutated = { segments, backupPath };
      }
    });
    if (mutated?.backupPath) {
      await rm(mutated.backupPath, { force: true }).catch(() => undefined);
    }
    return { ok: true };
  } catch (error) {
    if (mutated) {
      await restoreOrDeleteStorageFile(mutated.segments, mutated.backupPath);
    }
    throw error;
  }
}
