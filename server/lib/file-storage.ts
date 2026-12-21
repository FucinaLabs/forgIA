import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  opendir,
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
  try {
    await writeFileDurable(staging, encrypted);
  } catch (error) {
    await rm(staging, { force: true }).catch(() => undefined);
    throw error;
  }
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

type LogoKind = "organization" | "clients" | "projects";

function logoSegments(
  companyId: string,
  kind: LogoKind,
  resourceId?: string,
  version?: string | null,
) {
  assertUuid(companyId, "companyId");
  if (version) assertUuid(version, "logoVersion");
  if (kind === "organization") {
    const id = version ?? resourceId;
    if (id) assertUuid(id, "logoVersion");
    return [
      "logos",
      companyId,
      id ? `organization-${id}.enc` : "organization.enc",
    ];
  }
  assertUuid(resourceId || "", "resourceId");
  return ["logos", companyId, kind, `${version ?? resourceId}.enc`];
}

// Only the organization holding its photo row lock may reconcile these files.
// Legacy .bak files lack the resource ID needed to identify a safe restore.
export async function pruneLogoFiles(
  companyId: string,
  kind: LogoKind,
  keep: ReadonlySet<string>,
) {
  assertUuid(companyId, "companyId");
  const logos = storageFilePath(["logos"]);
  const org = join(logos, companyId);
  const dir = kind === "organization" ? org : join(org, kind);
  try {
    for (const path of new Set([logos, org, dir]))
      if (!(await lstat(path)).isDirectory()) return;
    for await (const entry of await opendir(dir)) {
      const name = entry.name;
      if (!entry.isFile() || keep.has(name)) continue;
      const version =
        kind === "organization"
          ? name.match(/^organization-(.+)\.enc$/)?.[1]
          : name.match(/^(.+)\.enc$/)?.[1];
      if (
        (kind === "organization" && name === "organization.enc") ||
        (version && UUID_RE.test(version)) ||
        (name.startsWith(".tmp-") && UUID_RE.test(name.slice(5)))
      ) {
        await rm(join(dir, name), { force: true });
      }
    }
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }
}

function logoAad(
  companyId: string,
  kind: LogoKind,
  resourceId?: string,
  version?: string | null,
) {
  if (kind === "organization") {
    const id = version ?? resourceId;
    return id ? `${companyId}:organization:${id}` : `${companyId}:organization`;
  }
  const scope = `${companyId}:${kind}:${resourceId}`;
  return version ? `${scope}:${version}` : scope;
}

export function writeEncryptedLogoFile(
  companyId: string,
  kind: LogoKind,
  resourceId: string | undefined,
  payload: Buffer,
  version?: string | null,
) {
  return writeEncryptedStorageFile(
    logoSegments(companyId, kind, resourceId, version),
    "resource-logo",
    logoAad(companyId, kind, resourceId, version),
    payload,
  );
}

export function readEncryptedLogoFile(
  companyId: string,
  kind: LogoKind,
  resourceId?: string,
  version?: string | null,
) {
  return readEncryptedStorageFile(
    logoSegments(companyId, kind, resourceId, version),
    "resource-logo",
    logoAad(companyId, kind, resourceId, version),
  );
}

export function deleteEncryptedLogoFile(
  companyId: string,
  kind: LogoKind,
  resourceId?: string,
  version?: string | null,
) {
  return deleteStorageFile(logoSegments(companyId, kind, resourceId, version));
}

export async function resolveLogoContent(
  companyId: string,
  kind: LogoKind,
  resourceId: string | undefined,
  row:
    | { storedOnDisk: boolean; content: Buffer | null; fileId: string | null }
    | undefined,
  onError?: (error: unknown) => void,
): Promise<Buffer | null> {
  if (!row) return null;
  if (row.storedOnDisk) {
    return readEncryptedLogoFile(companyId, kind, resourceId, row.fileId).catch(
      (error) => {
        onError?.(error);
        return null;
      },
    );
  }
  return row.content;
}

export async function runWithLogoFile(
  kind: LogoKind,
  resourceId: string | undefined,
  content: Buffer | null,
  persist: (
    stage: (
      companyId: string,
      previous?: string | null,
    ) => Promise<string | null>,
  ) => Promise<string>,
  isCurrent: (version: string) => Promise<boolean>,
): Promise<{ ok: true }> {
  const version = content ? randomUUID() : null;
  let staged: string | undefined;
  let retired: string | null | undefined;
  try {
    const company = await persist(async (companyId, previous) => {
      retired = previous;
      if (content && version) {
        await writeEncryptedLogoFile(
          companyId,
          kind,
          resourceId,
          content,
          version,
        );
        staged = companyId;
      }
      return version;
    });
    await deleteEncryptedLogoFile(company, kind, resourceId, retired);
    return { ok: true };
  } catch (error) {
    // A failed COMMIT acknowledgement is not proof of rollback.
    if (staged && version && !(await isCurrent(version).catch(() => true))) {
      await deleteEncryptedLogoFile(staged, kind, resourceId, version);
    }
    throw error;
  }
}
