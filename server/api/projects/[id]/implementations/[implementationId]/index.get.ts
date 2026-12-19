import { getQuery } from "h3";
import { z } from "zod";
import { requireMember } from "../../../../../lib/identity";
import { fail } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import { implementationId } from "../../../../../domains/implementations/http";
import { defaultOrganizationId } from "../../../../../domains/organizations/schema";
import { getImplementationDetail } from "../../../../../domains/implementations/store";

const detailQuerySchema = z.strictObject({
  beforeMessageSeq: z.coerce.number().int().min(1).optional(),
  beforeCheckpointSeq: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const id = implementationId(event);
  const parsed = detailQuerySchema.safeParse(getQuery(event));
  if (!parsed.success) fail(400, "Controlla questo campo.");
  const orgId = event.context.organization?.id ?? defaultOrganizationId;
  return getImplementationDetail(actor.id, projectId(event), id, orgId, {
    beforeMessageSeq: parsed.data.beforeMessageSeq,
    beforeCheckpointSeq: parsed.data.beforeCheckpointSeq,
    limit: parsed.data.limit,
  });
});
