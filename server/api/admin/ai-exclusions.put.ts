import { requireAdmin } from "../../lib/identity";
import { body } from "../../lib/security";
import { updateOrganizationExclusions } from "../../domains/repositories/exclusions";
import { aiExclusionUpdateSchema } from "../../../shared/schemas/ai-exclusions";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  return updateOrganizationExclusions(
    actor.id,
    await body(event, aiExclusionUpdateSchema),
  );
});
