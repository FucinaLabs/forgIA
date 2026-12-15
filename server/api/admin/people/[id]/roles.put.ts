import { z } from "zod";
import { roleAssignmentsSchema } from "../../../../../shared/schemas/assignments";
import { saveRoleAssignments } from "../../../../domains/access/assignments";
import { requireAdmin } from "../../../../lib/identity";
import { body, fail } from "../../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = z.uuid().safeParse(getRouterParam(event, "id"));
  if (!id.success || !event.context.organization?.id)
    fail(400, "Persona o organizzazione non valida.");
  return saveRoleAssignments(
    actor.id,
    event.context.organization.id,
    id.data,
    await body(event, roleAssignmentsSchema),
  );
});
