import { currentOrganizationId } from "../../lib/database";
import { setActiveDiagnosticOperation } from "../audit/diagnostics";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { getDatabase, transaction } from "../../lib/database";
import {
  encryptValue,
  decryptValue,
  repositoryIdentity,
} from "../../lib/encryption";
import { fail } from "../../lib/security";
import {
  readProject,
  assertProjectCapability,
  assertProjectEditable,
  assertProjectRevision,
  lockProjects,
  projectAudit,
  bumpProject,
} from "../projects/policy";
import type {
  RepositoryInput,
  RepositoryRecord,
} from "../../../shared/schemas/repositories";
import { repositoryUrl } from "./url";
import {
  hasRepositoryCheckout,
  remoteGit,
  removeRepositoryCheckout,
  repositoryCheckoutPath,
} from "./git";
type Stored = {
  id: string;
  project_id: string;
  name: string;
  url_encrypted: Buffer;
  visibility: "public" | "private";
  username: string;
  token_encrypted: Buffer | null;
  reference_branch: string | null;
  revision: number;
  checked_at: Date;
  head_oid: string | null;
  synced_at: Date | null;
};
const aad = (company: string, id: string) => `${company}:${id}`;
async function manager(db: pg.PoolClient, actor: string, projectId: string) {
  const project = await readProject(db, actor, projectId);
  assertProjectCapability(project, "project.repositories.manage");
  assertProjectEditable(project);
  return project;
}
async function stored(db: pg.PoolClient, projectId: string, id: string) {
  const row = (
    await db.query<Stored>(
      "SELECT * FROM forgia_repository WHERE id=$1 AND project_id=$2",
      [id, projectId],
    )
  ).rows[0];
  if (!row) fail(404, "Repository non trovato.");
  return row;
}
function record(row: Stored, company: string): RepositoryRecord {
  return {
    id: row.id,
    name: row.name,
    url: decryptValue(row.url_encrypted, "git-url", aad(company, row.id)),
    visibility: row.visibility,
    username: row.username,
    hasCredential: !!row.token_encrypted,
    referenceBranch: row.reference_branch,
    revision: row.revision,
    checkedAt: row.checked_at.toISOString(),
    headOid: row.head_oid,
    syncedAt: row.synced_at?.toISOString() || null,
  };
}
export function listRepositories(actor: string, projectId: string) {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await readProject(db, actor, projectId);
    const company = await currentOrganizationId(db);
    const rows = (
      await db.query<Stored>(
        "SELECT * FROM forgia_repository WHERE project_id=$1 ORDER BY lower(name),id",
        [projectId],
      )
    ).rows;
    return { items: rows.map((row) => record(row, company)) };
  });
}
async function assertNoRunningInterview(db: pg.PoolClient, projectId: string) {
  const running = await db.query(
    "SELECT 1 FROM forgia_interview WHERE project_id=$1 AND state='running' AND (expires_at IS NULL OR expires_at>now()) LIMIT 1",
    [projectId],
  );
  if (running.rowCount)
    fail(
      409,
      "Attendi il completamento dell’intervista in corso sul progetto prima di modificare o sincronizzare il repository.",
    );
}

async function ensureNoRunningInterview(projectId: string) {
  await transaction(async (db) => {
    await lockProjects(db);
    await assertNoRunningInterview(db, projectId);
  });
}

async function acquire(
  actor: string,
  projectId: string,
  id: string | undefined,
  revision: number | undefined,
  checkRunningInterview = false,
) {
  return transaction(async (db) => {
    await lockProjects(db);
    const project = await manager(db, actor, projectId),
      company = await currentOrganizationId(db);
    if (!id)
      return {
        row: undefined,
        company,
        lease: undefined,
        projectRevision: project.revision,
      };
    const row = await stored(db, projectId, id);
    assertProjectRevision(row.revision, revision ?? -1);
    if (checkRunningInterview) await assertNoRunningInterview(db, projectId);
    const lease = await reserveRepositoryActivity(db, id);
    return { row, company, lease, projectRevision: project.revision };
  });
}
export async function reserveRepositoryActivity(
  db: pg.PoolClient,
  id: string,
  seconds = 90,
) {
  const lease = randomUUID();
  const reserved = await db.query(
    `INSERT INTO forgia_repository_activity(repository_id,lease_id,expires_at)
     VALUES($1,$2,now()+make_interval(secs=>$3))
     ON CONFLICT (repository_id) DO UPDATE SET lease_id=excluded.lease_id,expires_at=excluded.expires_at
     WHERE forgia_repository_activity.expires_at<now()`,
    [id, lease, seconds],
  );
  if (!reserved.rowCount)
    fail(409, "Il repository ha un’attività in corso. Riprova al termine.");
  return lease;
}
export async function releaseRepositoryActivity(
  id: string | undefined,
  lease: string | undefined,
) {
  if (id && lease)
    await transaction((db) =>
      db.query(
        "DELETE FROM forgia_repository_activity WHERE repository_id=$1 AND lease_id=$2",
        [id, lease],
      ),
    );
}
async function withRepositoryLeaseHeartbeat<T>(
  id: string | undefined,
  lease: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  if (!id || !lease) return fn();
  const database = getDatabase();
  const timer = setInterval(() => {
    void database
      .query(
        "UPDATE forgia_repository_activity SET expires_at=clock_timestamp()+interval '90 seconds' WHERE repository_id=$1 AND lease_id=$2 AND expires_at>clock_timestamp()",
        [id, lease],
      )
      .catch(() => undefined);
  }, 30_000);
  timer.unref();
  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}
function credentials(
  input: RepositoryInput,
  company: string,
  id: string,
  row: Stored | undefined,
) {
  const parsed = repositoryUrl(input.url);
  if (input.visibility === "public" && (parsed.token || input.token))
    fail(400, "I repository pubblici non usano credenziali.");
  if (parsed.token && input.credentialMode !== "saved")
    fail(
      400,
      "Un token nell’URL richiede la modalità con credenziale salvata.",
    );
  const username = parsed.username || input.username || "oauth2";
  // A stored token is only reused at its original origin and path.
  const same =
    row &&
    parsed.url === decryptValue(row.url_encrypted, "git-url", aad(company, id));
  const token =
    input.visibility === "public"
      ? ""
      : parsed.token ||
        input.token ||
        (same && input.credentialMode === "saved" && row?.token_encrypted
          ? decryptValue(row.token_encrypted, "git-token", aad(company, id))
          : "");
  if (input.visibility === "private" && !token)
    fail(422, "Inserisci il token per questa operazione Git.");
  return {
    ...parsed,
    username: input.visibility === "public" ? "" : username,
    token,
  };
}
export async function probeRepository(
  actor: string,
  projectId: string,
  input: RepositoryInput,
  id?: string,
) {
  const lock = await acquire(actor, projectId, id, input.revision);
  try {
    const connection = credentials(
      input,
      lock.company,
      id || randomUUID(),
      lock.row,
    );
    const result = await remoteGit(
      connection.url,
      connection.username,
      connection.token,
      undefined,
      { operation: "probe", projectId, repositoryId: id },
    );
    await transaction(async (db) => {
      await manager(db, actor, projectId);
    });
    return result;
  } finally {
    await releaseRepositoryActivity(id, lock.lease);
  }
}
export async function saveRepository(
  actor: string,
  projectId: string,
  input: RepositoryInput,
  id?: string,
) {
  setActiveDiagnosticOperation({
    area: "git",
    name: id ? "repository.update" : "repository.create",
    targetType: "repository",
    targetId: id,
  });
  const lock = await acquire(actor, projectId, id, input.revision, !!id),
    repositoryId = id || randomUUID();
  try {
    const connection = credentials(input, lock.company, repositoryId, lock.row);
    const oldUrl = lock.row
      ? decryptValue(
          lock.row.url_encrypted,
          "git-url",
          aad(lock.company, repositoryId),
        )
      : undefined;
    const result = await withRepositoryLeaseHeartbeat(id, lock.lease, () =>
      remoteGit(
        connection.url,
        connection.username,
        connection.token,
        undefined,
        {
          operation: id ? "update" : "create",
          projectId,
          repositoryId,
        },
      ),
    );
    const branch =
      input.referenceBranch ||
      (!lock.row ? result.defaultBranch : lock.row.reference_branch);
    if (branch && !result.branches.includes(branch) && !result.empty)
      fail(422, "Il branch scelto non è disponibile. Scegli un altro branch.");
    const needsCopy =
      !lock.row ||
      oldUrl !== connection.url ||
      lock.row.reference_branch !== branch;
    // Acquire the code before publishing a new link or replacing its source.
    // The existing copy remains usable if Git or the final authorization fails.
    if (needsCopy && (!branch || result.empty))
      fail(
        422,
        "Il collegamento richiede un branch con codice da acquisire. Controlla il repository e il branch di riferimento.",
      );
    if (needsCopy && id) {
      await ensureNoRunningInterview(projectId);
    }
    const copy = needsCopy
      ? await withRepositoryLeaseHeartbeat(id, lock.lease, () =>
          remoteGit(
            connection.url,
            connection.username,
            connection.token,
            {
              branch: branch!,
              previousOid: null,
              checkoutDir: repositoryCheckoutPath(
                lock.company,
                projectId,
                repositoryId,
              ),
            },
            {
              operation: id ? "update" : "create",
              projectId,
              repositoryId,
            },
          ),
        )
      : undefined;
    if (needsCopy && (!copy?.checkoutUpdated || !copy.headOid))
      fail(422, "Impossibile acquisire la copia del repository. Riprova.");
    try {
      const saved = await transaction(async (db) => {
        await lockProjects(db);
        const project = await manager(db, actor, projectId);
        assertProjectRevision(project.revision, lock.projectRevision);
        if (id) {
          if (needsCopy) await assertNoRunningInterview(db, projectId);
          const current = await stored(db, projectId, id);
          assertProjectRevision(current.revision, input.revision ?? -1);
          if (
            !(
              await db.query(
                "SELECT 1 FROM forgia_repository_activity WHERE repository_id=$1 AND lease_id=$2 AND expires_at>clock_timestamp() FOR UPDATE",
                [id, lock.lease],
              )
            ).rowCount
          )
            fail(409, "La verifica è scaduta. Riprova.");
        }
        const identity = repositoryIdentity(connection.identity);
        if (id)
          await db.query(
            "UPDATE public.forgia_repository_key SET identity_hash=$1 WHERE id=$2 AND organization_id=$3",
            [identity, id, lock.company],
          );
        else
          await db.query(
            "INSERT INTO public.forgia_repository_key(id,organization_id,identity_hash) VALUES($1,$2,$3)",
            [repositoryId, lock.company, identity],
          );
        const encryptedToken =
          input.visibility === "private" && input.credentialMode === "saved"
            ? encryptValue(
                connection.token,
                "git-token",
                aad(lock.company, repositoryId),
              )
            : null;
        const encryptedUrl = encryptValue(
          connection.url,
          "git-url",
          aad(lock.company, repositoryId),
        );
        if (id)
          await db.query(
            "UPDATE forgia_repository SET name=$1,url_encrypted=$2,visibility=$3,username=$4,token_encrypted=$5,reference_branch=$6,checked_at=now(),revision=revision+1 WHERE id=$7",
            [
              input.name,
              encryptedUrl,
              input.visibility,
              connection.username,
              encryptedToken,
              branch,
              id,
            ],
          );
        else
          await db.query(
            "INSERT INTO forgia_repository(id,project_id,name,url_encrypted,visibility,username,token_encrypted,reference_branch) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
            [
              repositoryId,
              projectId,
              input.name,
              encryptedUrl,
              input.visibility,
              connection.username,
              encryptedToken,
              branch,
            ],
          );
        if (id && needsCopy) {
          // Changing the URL or base branch invalidates prior clones even if
          // the operator later restores the old settings. Rotation alone does not.
          await db.query(
            "UPDATE forgia_implementation_repo SET source_identity_hash=NULL WHERE repository_id=$1 AND source_identity_hash IS NOT NULL",
            [id],
          );
        }
        if (copy?.checkoutUpdated) {
          await db.query(
            "UPDATE forgia_repository SET synced_at=now(),head_oid=$1 WHERE id=$2",
            [copy.headOid, repositoryId],
          );
        }
        await bumpProject(db, projectId);
        await projectAudit(
          db,
          actor,
          id ? "project.repository.updated" : "project.repository.connected",
          projectId,
          { repositoryId },
        );
        await copy?.publishCheckout?.();
        return { id: repositoryId };
      });
      await copy?.commitCheckout?.();
      return saved;
    } catch (error) {
      await copy?.rollbackCheckout?.();
      throw error;
    }
  } catch (cause) {
    if ((cause as { code?: string }).code === "23505")
      fail(409, "Questo repository è già collegato a un progetto.");
    throw cause;
  } finally {
    await releaseRepositoryActivity(id, lock.lease);
  }
}
export async function disconnectRepository(
  actor: string,
  projectId: string,
  id: string,
  revision: number,
) {
  const company = await transaction(async (db) => {
    await lockProjects(db);
    await manager(db, actor, projectId);
    const row = await stored(db, projectId, id);
    assertProjectRevision(row.revision, revision);
    await assertNoRunningInterview(db, projectId);
    if (
      (
        await db.query(
          "SELECT 1 FROM forgia_repository_activity WHERE repository_id=$1 AND expires_at>now()",
          [id],
        )
      ).rowCount
    )
      fail(409, "Il repository ha un’attività in corso. Riprova al termine.");
    await db.query("DELETE FROM forgia_repository WHERE id=$1", [id]);
    await bumpProject(db, projectId);
    await projectAudit(
      db,
      actor,
      "project.repository.disconnected",
      projectId,
      { repositoryId: id },
    );
    return currentOrganizationId(db);
  });
  await removeRepositoryCheckout(company, projectId, id).catch(() => undefined);
  return { updated: true };
}
export function removeRepositoryCredential(
  actor: string,
  projectId: string,
  id: string,
  revision: number,
) {
  return transaction(async (db) => {
    await lockProjects(db);
    await manager(db, actor, projectId);
    const row = await stored(db, projectId, id);
    assertProjectRevision(row.revision, revision);
    if (
      (
        await db.query(
          "SELECT 1 FROM forgia_repository_activity WHERE repository_id=$1 AND expires_at>now()",
          [id],
        )
      ).rowCount
    )
      fail(409, "Il repository ha un’attività in corso. Riprova al termine.");
    await db.query(
      "UPDATE forgia_repository SET token_encrypted=NULL,revision=revision+1 WHERE id=$1",
      [id],
    );
    await bumpProject(db, projectId);
    await projectAudit(
      db,
      actor,
      "project.repository.credential.removed",
      projectId,
      { repositoryId: id },
    );
    return { updated: true };
  });
}

export async function synchronizeRepository(
  actor: string,
  projectId: string,
  id: string,
  input: { revision: number; token: string },
) {
  setActiveDiagnosticOperation({
    area: "git",
    name: "repository.synchronize",
    targetType: "repository",
    targetId: id,
  });
  const lock = await acquire(actor, projectId, id, input.revision, true);
  try {
    const row = lock.row!;
    if (!row.reference_branch)
      fail(422, "Seleziona un branch di riferimento prima di sincronizzare.");
    const connection = credentials(
      {
        name: row.name,
        url: decryptValue(row.url_encrypted, "git-url", aad(lock.company, id)),
        visibility: row.visibility,
        username: row.username,
        token: input.token,
        credentialMode: row.token_encrypted ? "saved" : "temporary",
        referenceBranch: row.reference_branch,
      },
      lock.company,
      id,
      row,
    );
    const hasCheckout = await hasRepositoryCheckout(
      lock.company,
      projectId,
      id,
    );
    await ensureNoRunningInterview(projectId);
    const result = await withRepositoryLeaseHeartbeat(id, lock.lease, () =>
      remoteGit(
        connection.url,
        connection.username,
        connection.token,
        {
          branch: row.reference_branch!,
          previousOid: row.synced_at && hasCheckout ? row.head_oid : null,
          checkoutDir: repositoryCheckoutPath(lock.company, projectId, id),
        },
        { operation: "synchronize", projectId, repositoryId: id },
      ),
    );
    try {
      const synchronized = await transaction(async (db) => {
        await lockProjects(db);
        const project = await manager(db, actor, projectId);
        assertProjectRevision(project.revision, lock.projectRevision);
        await assertNoRunningInterview(db, projectId);
        const current = await stored(db, projectId, id);
        assertProjectRevision(current.revision, input.revision);
        if (
          !(
            await db.query(
              "SELECT 1 FROM forgia_repository_activity WHERE repository_id=$1 AND lease_id=$2 AND expires_at>clock_timestamp() FOR UPDATE",
              [id, lock.lease],
            )
          ).rowCount
        )
          fail(409, "La verifica è scaduta. Riprova.");
        await db.query(
          "UPDATE forgia_repository SET synced_at=now(),checked_at=now(),head_oid=$1,revision=revision+1 WHERE id=$2",
          [result.headOid, id],
        );
        await bumpProject(db, projectId);
        await projectAudit(
          db,
          actor,
          "project.repository.synchronized",
          projectId,
          { repositoryId: id },
        );
        await result.publishCheckout?.();
        return { updated: !!result.checkoutUpdated, headOid: result.headOid };
      });
      await result.commitCheckout?.();
      return synchronized;
    } catch (error) {
      await result.rollbackCheckout?.();
      throw error;
    }
  } finally {
    await releaseRepositoryActivity(id, lock.lease);
  }
}

/** Read-only remote HEAD check for an interview; allows parallel checks across interviews on the same project. */
export async function checkInterviewRepository(
  actor: string,
  projectId: string,
  id: string,
  revision: number,
) {
  const { row, company } = await transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await manager(db, actor, projectId);
    const company = await currentOrganizationId(db);
    const row = await stored(db, projectId, id);
    assertProjectRevision(row.revision, revision);
    if (
      (
        await db.query(
          "SELECT 1 FROM forgia_repository_activity WHERE repository_id=$1 AND expires_at>now()",
          [id],
        )
      ).rowCount
    )
      fail(409, "Il repository ha un’attività in corso. Riprova al termine.");
    return { row, company };
  });
  let freshness: "current" | "stale" | "unknown" = "unknown";
  const hasCheckout = await hasRepositoryCheckout(company, projectId, id);
  if (!hasCheckout) freshness = "stale";
  else if (
    row.reference_branch &&
    (row.visibility === "public" || row.token_encrypted)
  ) {
    try {
      const result = await remoteGit(
        decryptValue(row.url_encrypted, "git-url", aad(company, id)),
        row.username,
        row.token_encrypted
          ? decryptValue(row.token_encrypted, "git-token", aad(company, id))
          : "",
        {
          branch: row.reference_branch,
          previousOid: row.head_oid,
          checkOnly: true,
        },
        { operation: "check", projectId, repositoryId: id },
      );
      freshness = result.headOid === row.head_oid ? "current" : "stale";
    } catch {
      freshness = "unknown";
    }
  }
  await transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await manager(db, actor, projectId);
    assertProjectRevision((await stored(db, projectId, id)).revision, revision);
  });
  return freshness;
}
