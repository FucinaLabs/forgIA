import { projectLookupSchema } from "../../../../../shared/schemas/projects";
import { lookupProjectPerson } from "../../../../domains/projects/participants";
import { projectId } from "../../../../domains/projects/http";
import { requireMember } from "../../../../lib/identity";
import { body, limited } from "../../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, projectLookupSchema);
  await limited(`projects:lookup:${actor.id}`, 30);
  return lookupProjectPerson(actor.id, projectId(event), input.email);
});
