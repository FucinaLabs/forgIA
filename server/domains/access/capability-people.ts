import { projectCapabilityIds } from "../../../shared/access/projects";
import { clientCapabilityIds } from "../../../shared/access/clients";
import { transaction } from "../../lib/database";
import { fail } from "../../lib/security";

export function capabilityPeople(actorId: string, capabilityId: string) {
  const project = (projectCapabilityIds as readonly string[]).includes(
    capabilityId,
  );
  if (
    !project &&
    !(clientCapabilityIds as readonly string[]).includes(capabilityId)
  )
    fail(400, "Capability non valida.");
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    if (
      !(
        await db.query('SELECT 1 FROM "user" WHERE id=$1 AND "isAdmin"', [
          actorId,
        ])
      ).rowCount
    )
      fail(403, "Permesso amministrativo revocato.");
    const predicate = project
      ? "EXISTS(SELECT 1 FROM forgia_project p WHERE forgia_project_has_capability(p.id,u.id,$1))"
      : "EXISTS(SELECT 1 FROM forgia_client c WHERE forgia_client_has_capability(c.id,u.id,$1))";
    const result = await db.query<{ id: string }>(
      `SELECT u.id FROM "user" u WHERE u.id NOT LIKE 'preview:%' AND (${predicate}) ORDER BY u.id`,
      [capabilityId],
    );
    return { capabilityId, personIds: result.rows.map((person) => person.id) };
  });
}
