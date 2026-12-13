import { randomUUID } from "node:crypto";
import { transaction } from "../../lib/database";
import { fail } from "../../lib/security";
import type {
  ProjectCreateInput,
  ProjectUpdateInput,
} from "../../../shared/types/projects";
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
export function updateProject(
  actorId: string,
  id: string,
  input: ProjectUpdateInput,
) {
  return uniqueProjectName(() =>
    transaction(async (db) => {
      await lockProjects(db);
      const project = await readProject(db, actorId, id);
      assertProjectCapability(project, "project.update");
      assertProjectEditable(project);
      assertProjectRevision(project.revision, input.revision);
      await db.query(
        "UPDATE forgia_project SET name = $2, description = $3 WHERE id = $1",
        [id, input.name, input.description],
      );
      await bumpProject(db, id);
      await projectAudit(db, actorId, "project.updated", id);
      return { updated: true };
    }),
  );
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
export function changeProjectState(
  actorId: string,
  id: string,
  action: "archive" | "reactivate" | "delete" | "restore" | "purge",
  revision: number,
) {
  return transaction(async (db) => {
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
    if (action === "purge")
      await db.query("DELETE FROM forgia_project WHERE id = $1", [id]);
    else {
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
}
