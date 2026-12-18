import type { ProjectAccessInput } from "../../../shared/types/projects";
import type { ProjectOverride } from "../../../shared/access/projects";
import { transaction } from "../../lib/database";
import { fail } from "../../lib/security";
import {
  assertProjectCapability,
  assertProjectEditable,
  assertProjectRevision,
  lockProjects,
  projectAudit,
  readProject,
} from "./policy";
export async function getProjectAccess(_actorId: string, _id: string) {
  fail(
    410,
    "Le capability locali sono state rimosse. Usa i ruoli dei partecipanti.",
  );
}
export async function updateProjectAccess(
  _actorId: string,
  _id: string,
  _personId: string,
  _input: ProjectAccessInput,
) {
  fail(
    410,
    "Le capability locali sono state rimosse. Usa i ruoli dei partecipanti.",
  );
}
export async function resetProjectDenial(
  _actorId: string,
  _id: string,
  _input: { revision: number; capabilityId: ProjectOverride["capabilityId"] },
) {
  fail(410, "Le negazioni personali sono state rimosse.");
}
export async function updateProjectProfile(
  _actorId: string,
  _profileId: string,
  _input: {
    revision: number;
    capabilityIds: ProjectOverride["capabilityId"][];
  },
) {
  fail(410, "Le capability configurabili sono state rimosse.");
}
export function nominateProjectAdmin(
  actorId: string,
  id: string,
  input: { revision: number; personId: string; isProjectAdmin: boolean },
) {
  return transaction(async (db) => {
    await lockProjects(db);
    const project = await readProject(db, actorId, id);
    assertProjectCapability(project, "project.participants.manage");
    assertProjectEditable(project, true);
    assertProjectRevision(project.accessRevision, input.revision);
    if (
      !(
        await db.query(
          `SELECT 1 FROM "user" WHERE id=$1 AND id NOT LIKE 'preview:%'`,
          [input.personId],
        )
      ).rowCount
    )
      fail(404, "Persona non trovata.");
    const participating = Boolean(
      (
        await db.query(
          "SELECT 1 FROM forgia_project_participation WHERE project_id = $1 AND person_id = $2",
          [id, input.personId],
        )
      ).rowCount,
    );
    const current = Boolean(
      (
        await db.query(
          "SELECT 1 FROM forgia_project_person WHERE project_id = $1 AND person_id = $2 AND is_project_admin",
          [id, input.personId],
        )
      ).rowCount,
    );
    if (current === input.isProjectAdmin)
      fail(409, "Il ruolo amministratore è già nello stato richiesto.");
    if (input.isProjectAdmin) {
      if (!participating) {
        if (
          (
            await db.query(
              "SELECT 1 FROM forgia_project_exclusion WHERE project_id=$1 AND person_id=$2",
              [id, input.personId],
            )
          ).rowCount
        )
          fail(409, "Riammetti prima la persona nel progetto.");
      }
      await db.query(
        "INSERT INTO forgia_project_person (project_id, person_id, direct, is_project_admin) VALUES ($1, $2, true, true) ON CONFLICT (project_id, person_id) DO UPDATE SET direct = forgia_project_person.direct OR EXCLUDED.direct, is_project_admin = true",
        [id, input.personId],
      );
    } else
      await db.query(
        "UPDATE forgia_project_person SET is_project_admin = false WHERE project_id = $1 AND person_id = $2",
        [id, input.personId],
      );
    await db.query(
      "UPDATE forgia_project SET revision = revision + CASE WHEN $2 THEN 1 ELSE 0 END, access_revision = access_revision + 1 WHERE id = $1",
      [id, input.isProjectAdmin && !participating],
    );
    await db.query(
      "UPDATE forgia_global_access_state SET revision=revision+1 WHERE person_id=$1",
      [input.personId],
    );
    await db.query(
      "UPDATE forgia_client SET access_revision=access_revision+1 WHERE id=(SELECT client_id FROM forgia_project WHERE id=$1)",
      [id],
    );
    await projectAudit(
      db,
      actorId,
      input.isProjectAdmin ? "project.admin.granted" : "project.admin.revoked",
      id,
      { personId: input.personId },
    );
    return { updated: true };
  });
}
