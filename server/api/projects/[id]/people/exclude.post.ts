import { projectPersonSchema } from "../../../../../shared/schemas/projects";
import { changeProjectPerson } from "../../../../domains/projects/participants";
import { projectId } from "../../../../domains/projects/http";
import { requireMember } from "../../../../lib/identity";
import { body } from "../../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return changeProjectPerson(
    actor.id,
    projectId(event),
    await body(event, projectPersonSchema),
    "exclude",
  );
});
