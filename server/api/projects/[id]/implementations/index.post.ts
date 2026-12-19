import { requireMember } from "../../../../lib/identity";
import { body, limited } from "../../../../lib/security";
import { projectId } from "../../../../domains/projects/http";
import { createImplementation } from "../../../../domains/implementations/service";
import { implementationCreateSchema } from "../../../../../shared/schemas/implementations";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, implementationCreateSchema, 256 * 1024);
  await limited(
    `impl-create:${event.context.organization?.id}:${actor.id}`,
    10,
  );
  return createImplementation(actor.id, projectId(event), input);
});
