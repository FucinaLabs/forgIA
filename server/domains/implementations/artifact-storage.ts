import { rm } from "node:fs/promises";
import {
  assertUuid,
  storageFilePath,
  deleteStorageFile,
  readEncryptedStorageFile,
  writeEncryptedStorageFile,
} from "../../lib/file-storage";

function artifactSegments(
  orgId: string,
  implementationId: string,
  name: string,
) {
  assertUuid(orgId, "orgId");
  assertUuid(implementationId, "implementationId");
  if (!/^[a-zA-Z0-9._-]{1,120}$/.test(name))
    throw new Error("Invalid artifact name");
  return ["implementations", orgId, implementationId, `${name}.enc`];
}

function artifactAad(orgId: string, implementationId: string, name: string) {
  return `${orgId}:${implementationId}:${name}`;
}

function diffName(repoRowId: string, version?: string | null) {
  assertUuid(repoRowId, "repoRowId");
  if (!version) return `diff-${repoRowId}`;
  assertUuid(version, "artifactVersion");
  return `diff-${repoRowId}-${version}`;
}

export function writeEncryptedDiffArtifact(
  orgId: string,
  implementationId: string,
  repoRowId: string,
  diffText: string,
  version?: string,
) {
  const name = diffName(repoRowId, version);
  return writeEncryptedStorageFile(
    artifactSegments(orgId, implementationId, name),
    "implementation-artifact",
    artifactAad(orgId, implementationId, name),
    Buffer.from(diffText, "utf8"),
  );
}

export async function readEncryptedDiffArtifact(
  orgId: string,
  implementationId: string,
  repoRowId: string,
  version?: string | null,
): Promise<string> {
  const name = diffName(repoRowId, version);
  const buffer = await readEncryptedStorageFile(
    artifactSegments(orgId, implementationId, name),
    "implementation-artifact",
    artifactAad(orgId, implementationId, name),
  );
  return buffer.toString("utf8");
}

export function deleteEncryptedDiffArtifact(
  orgId: string,
  implementationId: string,
  repoRowId: string,
  version?: string | null,
) {
  const name = diffName(repoRowId, version);
  return deleteStorageFile(artifactSegments(orgId, implementationId, name));
}

export function deleteEncryptedImplementationArtifacts(
  orgId: string,
  implementationId: string,
) {
  assertUuid(orgId, "orgId");
  assertUuid(implementationId, "implementationId");
  // The durable cleanup task must see failures and retain the pending flag.
  return rm(storageFilePath(["implementations", orgId, implementationId]), {
    force: true,
    recursive: true,
  });
}
