import { projectCreateSchema } from "../../../shared/schemas/projects";
import { createProject } from "../../domains/projects/commands";
import { requireMember } from "../../lib/identity";
import { body, limited } from "../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, projectCreateSchema);
  await limited(`projects:create:${actor.id}`, 30);
  const result = await createProject(actor.id, input);
  setResponseStatus(event, 201);
  return result;
});
