import { z } from "zod";
import { requireMember } from "../../lib/identity";
import { fail } from "../../lib/security";
import { resolveResourceOrganization } from "../../domains/navigation/resolve";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = z
    .object({ kind: z.enum(["client", "project"]), id: z.uuid() })
    .strict()
    .safeParse(getQuery(event));
  if (!input.success) fail(400, "Filtri non validi.");
  return resolveResourceOrganization(
    actor.id,
    input.data.kind,
    input.data.id,
    event.context.organization?.id,
  );
});
