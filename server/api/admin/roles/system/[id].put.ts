import { z } from "zod";
import { allCapabilityIds } from "../../../../../shared/access/capabilities";
import { requireAdmin } from "../../../../lib/identity";
import { body, fail } from "../../../../lib/security";
import { saveSystemRole } from "../../../../domains/access/roles";

const schema = z
  .object({
    revision: z.number().int().positive(),
    capabilityIds: z
      .array(z.enum(allCapabilityIds))
      .max(allCapabilityIds.length),
  })
  .strict();
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = getRouterParam(event, "id");
  if (!id) fail(400, "Ruolo non valido.");
  const input = await body(event, schema);
  return saveSystemRole(actor.id, id, input.revision, input.capabilityIds);
});
