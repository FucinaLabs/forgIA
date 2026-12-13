import { z } from "zod";
import { requireMember } from "../../lib/identity";
import { fail } from "../../lib/security";
import { resolveResourceCompany } from "../../domains/navigation/resolve";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = z
    .object({ kind: z.enum(["client", "project"]), id: z.uuid() })
    .strict()
    .safeParse(getQuery(event));
  if (!input.success) fail(400, "Filtri non validi.");
  return resolveResourceCompany(
    actor.id,
    input.data.kind,
    input.data.id,
    event.context.company?.id,
  );
});
