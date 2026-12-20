import type pg from "pg";
import { open, type FileHandle } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { transaction } from "../../lib/database";
import { getConfig } from "../../lib/config";
import { fail, audit } from "../../lib/security";
import {
  readProject,
  assertProjectCapability,
  assertProjectEditable,
  lockProjects,
  projectAudit,
} from "../projects/policy";
import { repositoryCheckoutPath } from "./git";
import {
  DEFAULT_AI_EXCLUSIONS,
  AI_EXCLUSION_FILE,
  AI_EXCLUSION_MAX_BYTES,
  parseAiExclusionText,
  interviewExclusionPolicySchema,
  type InterviewExclusionPolicy,
  type AiExclusionsView,
} from "../../../shared/schemas/ai-exclusions";

interface StoredRules {
  rules: string[];
  revision: number;
}
async function organizationRules(db: pg.PoolClient): Promise<StoredRules> {
  return (
    await db.query<StoredRules>(
      "SELECT rules,revision FROM forgia_ai_exclusions WHERE id=1",
    )
  ).rows[0]!;
}
function installationRules(): AiExclusionsView["inherited"] {
  return [
    { source: "built-in", rules: [...DEFAULT_AI_EXCLUSIONS] },
    { source: "installation", rules: getConfig().aiExclusions },
  ];
}
async function assertAdmin(db: pg.PoolClient, actor: string) {
  if (
    !(
      await db.query<{ isAdmin: boolean }>(
        'SELECT "isAdmin" FROM "user" WHERE id=$1',
        [actor],
      )
    ).rows[0]?.isAdmin
  )
    fail(403, "Permesso amministrativo revocato.");
}
export function getOrganizationExclusions(actor: string) {
  return transaction(async (db) => {
    await assertAdmin(db, actor);
    return { ...(await organizationRules(db)), inherited: installationRules() };
  });
}
export function updateOrganizationExclusions(
  actor: string,
  input: StoredRules,
) {
  return transaction(async (db) => {
    await lockProjects(db);
    await assertAdmin(db, actor);
    const changed = await db.query(
      "UPDATE forgia_ai_exclusions SET rules=$1,revision=revision+1 WHERE id=1 AND revision=$2",
      [JSON.stringify(input.rules), input.revision],
    );
    if (!changed.rowCount)
      fail(409, "Le esclusioni AI sono cambiate. Ricarica prima di salvare.");
    await audit(db, actor, "organization.ai-exclusions.updated");
    return { ...(await organizationRules(db)), inherited: installationRules() };
  });
}
async function organizationId(db: pg.PoolClient): Promise<string> {
  return (
    await db.query<{ id: string }>(
      "SELECT coalesce(nullif(current_setting('forgia.organization_id',true),''),'00000000-0000-4000-8000-000000000001') AS id",
    )
  ).rows[0]!.id;
}
async function repositoryFileRules(
  db: pg.PoolClient,
  projectId: string,
  repositoryId: string,
): Promise<string[]> {
  return exclusionFileRules(
    repositoryCheckoutPath(await organizationId(db), projectId, repositoryId),
  );
}

export async function exclusionFileRules(directory: string): Promise<string[]> {
  const path = join(directory, AI_EXCLUSION_FILE);
  let handle: FileHandle | undefined;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const info = await handle.stat();
    if (!info.isFile() || info.size > AI_EXCLUSION_MAX_BYTES)
      fail(
        422,
        "Il file .forgiaignore deve essere un file UTF-8 di massimo 8 KiB con regole valide.",
      );
    const buffer = Buffer.alloc(AI_EXCLUSION_MAX_BYTES + 1);
    let totalRead = 0;
    while (totalRead < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        totalRead,
        buffer.length - totalRead,
        null,
      );
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    const bytes = buffer.subarray(0, totalRead);
    if (bytes.length > AI_EXCLUSION_MAX_BYTES)
      fail(
        422,
        "Il file .forgiaignore deve essere un file UTF-8 di massimo 8 KiB con regole valide.",
      );
    return parseAiExclusionText(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return [];
    return fail(
      422,
      "Il file .forgiaignore deve essere un file UTF-8 di massimo 8 KiB con regole valide.",
    );
  } finally {
    await handle?.close();
  }
}
async function repositoryView(
  db: pg.PoolClient,
  projectId: string,
  id: string,
): Promise<AiExclusionsView> {
  const row = (
    await db.query<StoredRules>(
      "SELECT ai_exclusions AS rules,ai_exclusion_revision AS revision FROM forgia_repository WHERE id=$1 AND project_id=$2",
      [id, projectId],
    )
  ).rows[0];
  if (!row) fail(404, "Repository non trovato.");
  let fileRules: string[] = [];
  try {
    fileRules = await repositoryFileRules(db, projectId, id);
  } catch {
    fileRules = [];
  }
  return {
    ...row,
    inherited: [
      ...installationRules(),
      { source: "organization", rules: (await organizationRules(db)).rules },
      {
        source: "repository-file",
        rules: fileRules,
      },
    ],
  };
}
export function getRepositoryExclusions(
  actor: string,
  projectId: string,
  id: string,
) {
  return transaction(async (db) => {
    await readProject(db, actor, projectId);
    return repositoryView(db, projectId, id);
  });
}
export function updateRepositoryExclusions(
  actor: string,
  projectId: string,
  id: string,
  input: StoredRules,
) {
  return transaction(async (db) => {
    await lockProjects(db);
    const project = await readProject(db, actor, projectId);
    assertProjectCapability(project, "project.repositories.manage");
    assertProjectEditable(project);
    const changed = await db.query(
      "UPDATE forgia_repository SET ai_exclusions=$1,ai_exclusion_revision=ai_exclusion_revision+1 WHERE id=$2 AND project_id=$3 AND ai_exclusion_revision=$4",
      [JSON.stringify(input.rules), id, projectId, input.revision],
    );
    if (!changed.rowCount) {
      await repositoryView(db, projectId, id);
      fail(409, "Le esclusioni AI sono cambiate. Ricarica prima di salvare.");
    }
    await projectAudit(
      db,
      actor,
      "project.repository.ai-exclusions.updated",
      projectId,
      { repositoryId: id },
    );
    return repositoryView(db, projectId, id);
  });
}
export async function captureExclusionPolicy(
  db: pg.PoolClient,
  projectId: string,
  repositoryIds?: string[],
): Promise<InterviewExclusionPolicy> {
  const rows = (
    await db.query<{ id: string; rules: string[] }>(
      "SELECT id,ai_exclusions AS rules FROM forgia_repository WHERE project_id=$1 AND ($2::uuid[] IS NULL OR id=ANY($2)) ORDER BY id",
      [projectId, repositoryIds ?? null],
    )
  ).rows;
  const common = [
    ...DEFAULT_AI_EXCLUSIONS,
    ...getConfig().aiExclusions,
    ...(await organizationRules(db)).rules,
  ];
  const repositories = [];
  for (const row of rows) {
    repositories.push({
      id: row.id,
      rules: [
        ...new Set([
          ...common,
          ...row.rules,
          ...(await repositoryFileRules(db, projectId, row.id)),
        ]),
      ],
    });
  }
  return interviewExclusionPolicySchema.parse({
    version: 1,
    capturedAt: new Date().toISOString(),
    repositories,
  });
}
