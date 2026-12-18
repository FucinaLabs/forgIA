import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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

export async function writeEncryptedStorageFile(
  segments: string[],
  purpose: string,
  aad: string,
  payload: Buffer,
): Promise<void> {
  const target = storageFilePath(segments);
  const parent = dirname(target);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const encrypted = encryptBytes(payload, purpose, aad);
  const staging = join(parent, `.tmp-${randomUUID()}`);
  try {
    await writeFile(staging, encrypted, { mode: 0o600 });
    await rename(staging, target);
  } catch (error) {
    await rm(staging, { force: true }).catch(() => undefined);
    throw error;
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
  if (kind === "organization") return ["logos", companyId, "organization.enc"];
  assertUuid(resourceId || "", "resourceId");
  return ["logos", companyId, kind, `${resourceId}.enc`];
}

function logoAad(
  companyId: string,
  kind: "organization" | "clients" | "projects",
  resourceId?: string,
) {
  return kind === "organization"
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
): Promise<Buffer | null> {
  if (!row) return null;
  if (row.storedOnDisk) {
    return readEncryptedLogoFile(companyId, kind, resourceId).catch(() => null);
  }
  return row.content;
}

export async function runWithLogoFile(
  kind: "organization" | "clients" | "projects",
  resourceId: string | undefined,
  content: Buffer | null,
  persist: (writeLogo: (companyId: string) => Promise<void>) => Promise<string>,
): Promise<{ ok: true }> {
  let writtenCompanyId: string | undefined;
  try {
    const companyId = await persist(async (company) => {
      if (!content) return;
      await writeEncryptedLogoFile(company, kind, resourceId, content);
      writtenCompanyId = company;
    });
    if (!content) {
      await deleteEncryptedLogoFile(companyId, kind, resourceId);
    }
    return { ok: true };
  } catch (error) {
    if (writtenCompanyId) {
      await deleteEncryptedLogoFile(writtenCompanyId, kind, resourceId);
    }
    throw error;
  }
}
