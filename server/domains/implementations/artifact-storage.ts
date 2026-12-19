import {
  assertUuid,
  deleteStorageDir,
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

export function writeEncryptedDiffArtifact(
  orgId: string,
  implementationId: string,
  repoRowId: string,
  diffText: string,
) {
  assertUuid(repoRowId, "repoRowId");
  const name = `diff-${repoRowId}`;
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
): Promise<string> {
  assertUuid(repoRowId, "repoRowId");
  const name = `diff-${repoRowId}`;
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
) {
  assertUuid(repoRowId, "repoRowId");
  const name = `diff-${repoRowId}`;
  return deleteStorageFile(artifactSegments(orgId, implementationId, name));
}

export function deleteEncryptedImplementationArtifacts(
  orgId: string,
  implementationId: string,
) {
  assertUuid(orgId, "orgId");
  assertUuid(implementationId, "implementationId");
  return deleteStorageDir(["implementations", orgId, implementationId]);
}
