import {
  roleScopeSchema,
  roleUpdateSchema,
} from "../../../../../shared/schemas/roles";
import { profileIdSchema } from "../../../../../shared/schemas/access";
import { requireAdmin } from "../../../../lib/identity";
import { body, fail } from "../../../../lib/security";
import { saveRole } from "../../../../domains/access/roles";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const scope = roleScopeSchema.safeParse(getRouterParam(event, "scope"));
  const id = profileIdSchema.safeParse(getRouterParam(event, "id"));
  if (!scope.success || !id.success) fail(400, "Ruolo non valido.");
  const input = await body(event, roleUpdateSchema);
  if (input.fields.scope !== scope.data)
    fail(400, "Ambito del ruolo non valido.");
  return saveRole(actor.id, input.fields, {
    id: id.data,
    revision: input.revision,
  });
});
