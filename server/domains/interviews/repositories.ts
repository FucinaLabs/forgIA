import type pg from "pg";
import { fail } from "../../lib/security";
import { checkInterviewRepository } from "../repositories/service";
import { hasRepositoryCheckout } from "../repositories/git";
import type { InterviewSource } from "../../../shared/schemas/saved-interviews";
import type { InterviewExclusionPolicy } from "../../../shared/schemas/ai-exclusions";
import { captureExclusionPolicy } from "../repositories/exclusions";

async function currentCompanyId(db: pg.PoolClient) {
  return (
    await db.query<{ id: string }>(
      "SELECT coalesce(nullif(current_setting('forgia.organization_id',true),''),'00000000-0000-4000-8000-000000000001') AS id",
    )
  ).rows[0]!.id;
}

export async function repositoryMetadata(db: pg.PoolClient, projectId: string) {
  const companyId = await currentCompanyId(db);
  const rows = (
    await db.query<{
      id: string;
      name: string;
      commit: string | null;
      revision: number;
      syncedAt: Date | null;
    }>(
      `SELECT r.id,r.name,r.head_oid AS commit,r.revision,r.synced_at AS "syncedAt" FROM forgia_repository r WHERE r.project_id=$1 ORDER BY r.id`,
      [projectId],
    )
  ).rows;
  if (!rows.length)
    fail(422, "Collega un repository prima di avviare l’intervista.");
  if (rows.length > 50)
    fail(413, "I repository superano il limite dell’intervista.");
  const present = await Promise.all(
    rows.map((row) => hasRepositoryCheckout(companyId, projectId, row.id)),
  );
  if (
    rows.some((row, index) => !row.commit || !row.syncedAt || !present[index])
  )
    fail(409, "Sincronizza tutti i repository prima di avviare l’intervista.");
  if (
    (
      await db.query(
        "SELECT 1 FROM forgia_repository_activity a JOIN forgia_repository r ON r.id=a.repository_id WHERE r.project_id=$1 AND a.expires_at>now() LIMIT 1",
        [projectId],
      )
    ).rowCount
  )
    fail(409, "Il repository ha un’attività in corso. Riprova al termine.");
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    commit: row.commit!,
    revision: row.revision,
    path: `${companyId}/${projectId}/${row.id}`,
  }));
}
export async function checkRepositories(
  actor: string,
  projectId: string,
  rows: Awaited<ReturnType<typeof repositoryMetadata>>,
) {
  const result: InterviewSource[] = [];
  const deadline = Date.now() + 60000;
  // Limit Git subprocess concurrency and inspect every result.
  for (let index = 0; index < rows.length; index += 2) {
    const batch = await Promise.allSettled(
      rows.slice(index, index + 2).map(async (row) => ({
        id: row.id,
        name: row.name,
        commit: row.commit,
        revision: row.revision,
        freshness:
          Date.now() >= deadline
            ? "unknown"
            : await checkInterviewRepository(
                actor,
                projectId,
                row.id,
                row.revision,
              ),
      })),
    );
    for (const outcome of batch) {
      if (outcome.status === "rejected") throw outcome.reason;
      result.push(outcome.value);
    }
  }
  return result;
}
export function assertSources(
  actual: Awaited<ReturnType<typeof repositoryMetadata>>,
  expected: InterviewSource[],
  message = "I repository sono cambiati. Verifica nuovamente le copie prima di continuare.",
) {
  if (
    actual.length !== expected.length ||
    actual.some(
      (row) =>
        !expected.some(
          (source) =>
            source.id === row.id &&
            source.revision === row.revision &&
            source.commit === row.commit,
        ),
    )
  )
    fail(409, message);
}
export async function repositoryRefs(
  db: pg.PoolClient,
  projectId: string,
  savedPolicy?: InterviewExclusionPolicy,
) {
  const companyId = await currentCompanyId(db);
  const policy = savedPolicy ?? (await captureExclusionPolicy(db, projectId));
  return (
    await db.query<{
      id: string;
      name: string;
      commit: string;
    }>(
      `SELECT r.id,r.name,r.head_oid AS commit FROM forgia_repository r WHERE r.project_id=$1 ORDER BY r.id`,
      [projectId],
    )
  ).rows.map((row) => {
    const snapshot = policy.repositories.find((repo) => repo.id === row.id);
    if (!snapshot)
      fail(
        409,
        "I repository del progetto sono cambiati. Avvia una nuova intervista per applicare le esclusioni AI correnti.",
      );
    return {
      id: row.id,
      name: row.name,
      commit: row.commit,
      path: `${companyId}/${projectId}/${row.id}`,
      rules: snapshot.rules,
    };
  });
}
