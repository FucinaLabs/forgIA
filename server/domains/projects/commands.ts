import { lockedPhoto } from "../clients/resource-photo";
import type pg from "pg";
import { currentOrganizationId } from "../../lib/database";
import { randomUUID } from "node:crypto";
import { transaction } from "../../lib/database";
import { fail } from "../../lib/security";
import type {
  ProjectFields,
  ProjectCreateInput,
  ProjectUpdateInput,
} from "../../../shared/types/projects";
import { removeProjectCheckouts } from "../repositories/git";
import { releaseRuntimeSession } from "../interviews/preview";
import { deleteEncryptedLogoFile } from "../../lib/file-storage";
import { deleteEncryptedInterviewDir } from "../interviews/attachment-storage";
import {
  assertClientProjectCreation,
  assertProjectCapability,
  assertProjectEditable,
  assertProjectRevision,
  bumpProject,
  lockProjects,
  projectAudit,
  readProject,
} from "./policy";

async function uniqueProjectName<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505" &&
      "constraint" in error &&
      error.constraint === "forgia_project_unique_name"
    )
      fail(409, "Esiste già un progetto con questo nome per questo cliente.");
    throw error;
  }
}
export function createProject(actorId: string, input: ProjectCreateInput) {
  return uniqueProjectName(() =>
    transaction(async (db) => {
      await lockProjects(db);
      await assertClientProjectCreation(db, actorId, input.clientId);
      const id = randomUUID();
      await db.query(
        "INSERT INTO forgia_project (id, client_id, name, description) VALUES ($1, $2, $3, $4)",
        [id, input.clientId, input.name, input.description],
      );
      await db.query(
        "INSERT INTO forgia_project_person (project_id, person_id, is_project_admin) VALUES ($1, $2, true)",
        [id, actorId],
      );
      await projectAudit(db, actorId, "project.created", id, {
        clientId: input.clientId,
      });
      await projectAudit(db, actorId, "project.admin.granted", id, {
        personId: actorId,
      });
      return { id };
    }),
  );
}
export async function updateProjectFields(
  db: pg.PoolClient,
  actorId: string,
  id: string,
  input: ProjectFields,
) {
  await uniqueProjectName(() =>
    db.query(
      "UPDATE forgia_project SET name = $2, description = $3 WHERE id = $1",
      [id, input.name, input.description],
    ),
  );
  await projectAudit(db, actorId, "project.updated", id);
}
export function updateProject(
  actorId: string,
  id: string,
  input: ProjectUpdateInput,
) {
  return transaction(async (db) => {
    await lockProjects(db);
    const project = await readProject(db, actorId, id);
    assertProjectCapability(project, "project.update");
    assertProjectEditable(project);
    assertProjectRevision(project.revision, input.revision);
    await updateProjectFields(db, actorId, id, input);
    await bumpProject(db, id);
    return { updated: true };
  });
}
export function transferProject(
  actorId: string,
  id: string,
  input: { revision: number; clientId: string },
) {
  return uniqueProjectName(() =>
    transaction(async (db) => {
      await lockProjects(db);
      const project = await readProject(db, actorId, id);
      assertProjectCapability(project, "project.transfer");
      assertProjectEditable(project);
      assertProjectRevision(project.revision, input.revision);
      await assertClientProjectCreation(db, actorId, input.clientId);
      if (project.clientId === input.clientId)
        fail(409, "Il progetto appartiene già a questo cliente.");
      await db.query("UPDATE forgia_project SET client_id = $2 WHERE id = $1", [
        id,
        input.clientId,
      ]);
      await bumpProject(db, id);
      await projectAudit(db, actorId, "project.transferred", id, {
        clientId: input.clientId,
      });
      return { updated: true };
    }),
  );
}
export async function changeProjectState(
  actorId: string,
  id: string,
  action: "archive" | "reactivate" | "delete" | "restore" | "purge",
  revision: number,
) {
  let cleanup:
    | { companyId: string; fileId?: string | null; interviewIds: string[] }
    | undefined;
  const result = await transaction(async (db) => {
    await lockProjects(db);
    const project = await readProject(db, actorId, id);
    assertProjectCapability(project, `project.${action}`);
    assertProjectRevision(project.revision, revision);
    const valid =
      action === "archive"
        ? project.state === "active"
        : action === "reactivate"
          ? project.state === "archived"
          : action === "delete"
            ? project.state !== "trash"
            : project.state === "trash";
    if (!valid)
      fail(409, "Operazione non consentita nello stato attuale del progetto.");
    if (
      action === "purge" &&
      (
        await db.query(
          "SELECT 1 FROM forgia_repository_activity a JOIN forgia_repository r ON r.id=a.repository_id WHERE r.project_id=$1 AND a.expires_at>now()",
          [id],
        )
      ).rowCount
    )
      fail(409, "Il repository ha un’attività in corso. Riprova al termine.");
    if (
      action === "purge" &&
      (
        await db.query(
          "SELECT 1 FROM forgia_interview WHERE project_id=$1 AND state IN ('running','publishing') AND (expires_at IS NULL OR expires_at>now()) LIMIT 1",
          [id],
        )
      ).rowCount
    )
      fail(
        409,
        "Attendi il completamento dell’intervista in corso sul progetto prima di eliminarlo definitivamente.",
      );
    if (action === "purge") {
      const companyId = await currentOrganizationId(db);
      const interviewIds = (
        await db.query<{ id: string }>(
          "SELECT id FROM forgia_interview WHERE project_id=$1",
          [id],
        )
      ).rows.map((row) => row.id);
      cleanup = {
        companyId,
        interviewIds,
        fileId: (await lockedPhoto(db, "projects", id))?.fileId,
      };
      await db.query("DELETE FROM forgia_project WHERE id = $1", [id]);
    } else {
      const assignment = {
        archive: "archived_at = now()",
        reactivate: "archived_at = NULL",
        delete: "deleted_at = now()",
        restore: "deleted_at = NULL",
      }[action];
      await db.query(`UPDATE forgia_project SET ${assignment} WHERE id = $1`, [
        id,
      ]);
      await bumpProject(db, id);
    }
    await projectAudit(
      db,
      actorId,
      `project.${{ archive: "archived", reactivate: "reactivated", delete: "trashed", restore: "restored", purge: "purged" }[action]}`,
      id,
    );
    return { updated: true };
  });
  if (cleanup) {
    await removeProjectCheckouts(cleanup.companyId, id).catch(() => undefined);
    await deleteEncryptedLogoFile(
      cleanup.companyId,
      "projects",
      id,
      cleanup.fileId,
    );
    for (const interviewId of cleanup.interviewIds) {
      await releaseRuntimeSession(interviewId).catch(() => undefined);
      await deleteEncryptedInterviewDir(cleanup.companyId, interviewId);
    }
  }
  return result;
}
