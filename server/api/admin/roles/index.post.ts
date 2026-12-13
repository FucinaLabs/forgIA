import { roleFieldsSchema } from "../../../../shared/schemas/roles";
import { requireAdmin } from "../../../lib/identity";
import { body } from "../../../lib/security";
import { saveRole } from "../../../domains/access/roles";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const fields = await body(event, roleFieldsSchema);
  const result = await saveRole(actor.id, fields);
  setResponseStatus(event, 201);
  return result;
});
