import type pg from "pg";
import { fail } from "../../lib/security";
import { checkInterviewRepository } from "../repositories/service";
import type { InterviewSource } from "../../../shared/schemas/saved-interviews";

export async function repositoryMetadata(db: pg.PoolClient, projectId: string) {
  const rows = (
    await db.query<{
      id: string;
      name: string;
      commit: string;
      revision: number;
      size: number | null;
    }>(
      `SELECT r.id,r.name,r.head_oid AS commit,r.revision,octet_length(s.content) AS size FROM forgia_repository r LEFT JOIN forgia_repository_snapshot s ON s.repository_id=r.id WHERE r.project_id=$1 ORDER BY r.id`,
      [projectId],
    )
  ).rows;
  if (!rows.length)
    fail(422, "Collega un repository prima di avviare l’intervista.");
  if (rows.some((row) => !row.commit || !row.size))
    fail(409, "Sincronizza tutti i repository prima di avviare l’intervista.");
  if (
    rows.length > 20 ||
    rows.reduce((total, row) => total + (row.size || 0), 0) > 32 * 1024 * 1024
  )
    fail(413, "I repository superano il limite dell’intervista.");
  return rows;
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
export async function repositoryArchives(db: pg.PoolClient, projectId: string) {
  return (
    await db.query<{
      id: string;
      name: string;
      commit: string;
      content: Buffer;
    }>(
      `SELECT r.id,r.name,r.head_oid AS commit,s.content FROM forgia_repository r JOIN forgia_repository_snapshot s ON s.repository_id=r.id WHERE r.project_id=$1 ORDER BY r.id`,
      [projectId],
    )
  ).rows.map((row) => ({
    id: row.id,
    name: row.name,
    commit: row.commit,
    archive: row.content.toString("base64"),
  }));
}
