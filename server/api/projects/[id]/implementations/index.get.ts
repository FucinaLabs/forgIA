import { activityPageFields } from "../../../../../shared/schemas/pagination";
import { implementationStateSchema } from "../../../../../shared/schemas/implementations";
import { getQuery } from "h3";
import { z } from "zod";
import { fail } from "../../../../lib/security";
import { requireMember } from "../../../../lib/identity";
import { projectId } from "../../../../domains/projects/http";
import { defaultOrganizationId } from "../../../../domains/organizations/schema";
import { listImplementations } from "../../../../domains/implementations/store";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const orgId = event.context.organization?.id ?? defaultOrganizationId;
  const input = z
    .strictObject({
      ...activityPageFields(implementationStateSchema),
      q: z.string().trim().max(160).optional(),
    })
    .safeParse(getQuery(event));
  if (!input.success) fail(400, "Controlla questo campo.");
  return listImplementations(actor.id, projectId(event), orgId, input.data);
});
