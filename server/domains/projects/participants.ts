import type pg from "pg";
import type {
  ProjectParticipants,
  ProjectPerson,
} from "../../../shared/types/projects";
import { transaction } from "../../lib/database";
import { fail } from "../../lib/security";
import {
  assertProjectCapability,
  assertProjectEditable,
  assertProjectRevision,
  bumpProject,
  lockProjects,
  projectAudit,
  readProject,
} from "./policy";

async function participantRows(
  db: pg.PoolClient,
  id: string,
): Promise<ProjectPerson[]> {
  return (
    await db.query<ProjectPerson>(
      `SELECT u.id, u.name, u.email, u."isAdmin" AS "isGlobalAdmin",
      EXISTS (SELECT 1 FROM forgia_project_person WHERE project_id = $1 AND person_id = u.id AND direct) AS direct,
      EXISTS (SELECT 1 FROM forgia_project_person WHERE project_id = $1 AND person_id = u.id AND is_project_admin) AS "isProjectAdmin",
      u."isInstallationAdmin",EXISTS(SELECT 1 FROM forgia_client_manager m JOIN forgia_project p ON p.client_id=m.client_id WHERE p.id=$1 AND m.person_id=u.id) AS "isClientManager",
      EXISTS (SELECT 1 FROM forgia_project_exclusion WHERE project_id = $1 AND person_id = u.id) AS excluded
    FROM "user" u WHERE u.id NOT LIKE 'preview:%' AND u.id IN (
      SELECT person_id FROM forgia_project_participation WHERE project_id = $1
      UNION SELECT person_id FROM forgia_project_exclusion WHERE project_id = $1
      UNION SELECT person_id FROM forgia_project_person WHERE project_id = $1 AND is_project_admin
    ) ORDER BY lower(u.name), u.id`,
      [id],
    )
  ).rows;
}
async function assertParticipantManager(
  db: pg.PoolClient,
  actorId: string,
  id: string,
  write = false,
) {
  const project = await readProject(db, actorId, id);
  assertProjectCapability(project, "project.participants.manage");
  if (write) assertProjectEditable(project, true);
  return project;
}
export function getProjectParticipants(
  actorId: string,
  id: string,
): Promise<ProjectParticipants> {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const project = await readProject(db, actorId, id);
    const people = await participantRows(db, id);
    return { revision: project.revision, people };
  });
}
export function lookupProjectPerson(
  actorId: string,
  id: string,
  email: string,
) {
  return transaction(async (db) => {
    await assertParticipantManager(db, actorId, id, true);
    return {
      person:
        (
          await db.query<{
            id: string;
            name: string;
            email: string;
            excluded: boolean;
          }>(
            `SELECT u.id, u.name, u.email,
      EXISTS(SELECT 1 FROM forgia_project_exclusion WHERE project_id = $1 AND person_id = u.id) AS excluded
      FROM "user" u WHERE u.email = $2 AND u.id NOT LIKE 'preview:%'`,
            [id, email],
          )
        ).rows[0] ?? null,
    };
  });
}
export function changeProjectPerson(
  actorId: string,
  id: string,
  input: { revision: number; personId: string; confirmReadmission: boolean },
  action: "add" | "exclude",
) {
  return transaction(async (db) => {
    await lockProjects(db);
    const project = await assertParticipantManager(db, actorId, id, true);
    assertProjectRevision(project.revision, input.revision);
    const person = (
      await db.query<{ isAdmin: boolean }>(
        'SELECT "isAdmin" FROM "user" WHERE id = $1 AND id NOT LIKE \'preview:%\'',
        [input.personId],
      )
    ).rows[0];
    if (!person) fail(404, "Persona non trovata.");
    const excluded = Boolean(
      (
        await db.query(
          "SELECT 1 FROM forgia_project_exclusion WHERE project_id = $1 AND person_id = $2",
          [id, input.personId],
        )
      ).rowCount,
    );
    if (action === "add") {
      if (excluded && !input.confirmReadmission)
        fail(
          409,
          "La persona è esclusa. Conferma la riammissione per aggiungerla come Partecipante.",
        );
      if (excluded)
        await db.query(
          "DELETE FROM forgia_project_exclusion WHERE project_id = $1 AND person_id = $2",
          [id, input.personId],
        );
      const changed = await db.query(
        "INSERT INTO forgia_project_person (project_id, person_id) VALUES ($1, $2) ON CONFLICT (project_id, person_id) DO UPDATE SET direct = true WHERE NOT forgia_project_person.direct",
        [id, input.personId],
      );
      if (!changed.rowCount && !excluded)
        fail(409, "La persona partecipa già direttamente.");
      await projectAudit(
        db,
        actorId,
        excluded ? "project.person.readmitted" : "project.person.added",
        id,
        { personId: input.personId },
      );
    } else {
      if (actorId === input.personId)
        fail(
          403,
          "La rimozione dal progetto deve essere eseguita da un’altra persona autorizzata.",
        );
      if (person.isAdmin)
        fail(
          403,
          "Gli amministratori di ForgIA mantengono l’accesso a tutti i progetti.",
        );
      if (excluded) fail(409, "La persona è già esclusa dal progetto.");
      if (
        !(
          await db.query(
            "SELECT 1 FROM forgia_project_participation WHERE project_id = $1 AND person_id = $2",
            [id, input.personId],
          )
        ).rowCount
      )
        fail(404, "Partecipante non trovato.");
      // Readmission starts from Participant. Clear local roles and overrides now;
      // never revive them when the exclusion is lifted.
      const removed = await db.query<{ is_project_admin: boolean }>(
        "DELETE FROM forgia_project_person WHERE project_id = $1 AND person_id = $2 RETURNING is_project_admin",
        [id, input.personId],
      );
      if (removed.rows[0]?.is_project_admin) {
        await db.query(
          "UPDATE forgia_global_access_state SET revision=revision+1 WHERE person_id=$1",
          [input.personId],
        );
        await db.query(
          "UPDATE forgia_client SET access_revision=access_revision+1 WHERE id=(SELECT client_id FROM forgia_project WHERE id=$1)",
          [id],
        );
        await projectAudit(db, actorId, "project.admin.revoked", id, {
          personId: input.personId,
        });
      }
      await db.query(
        "DELETE FROM forgia_project_person_profile WHERE project_id = $1 AND person_id = $2",
        [id, input.personId],
      );
      await db.query(
        "DELETE FROM forgia_project_person_capability WHERE project_id = $1 AND person_id = $2",
        [id, input.personId],
      );
      await db.query(
        "INSERT INTO forgia_project_exclusion (project_id, person_id) VALUES ($1, $2)",
        [id, input.personId],
      );
      await projectAudit(db, actorId, "project.person.excluded", id, {
        personId: input.personId,
      });
    }
    await db.query(
      "UPDATE forgia_project SET access_revision = access_revision + 1 WHERE id = $1",
      [id],
    );
    await bumpProject(db, id);
    return { updated: true };
  });
}
