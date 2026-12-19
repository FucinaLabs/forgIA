import { requireMember } from "../../../../lib/identity";
import { projectId } from "../../../../domains/projects/http";
import { defaultOrganizationId } from "../../../../domains/organizations/schema";
import { listImplementations } from "../../../../domains/implementations/store";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const orgId = event.context.organization?.id ?? defaultOrganizationId;
  return listImplementations(actor.id, projectId(event), orgId);
});
