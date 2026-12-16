import { z } from "zod";
import { body } from "../../lib/security";
import { createOrganization } from "../../domains/organizations/service";
export default defineEventHandler(async (event) => {
  const input = await body(
    event,
    z
      .object({
        name: z.string().trim().min(1).max(120),
        description: z.string().trim().max(4000).default(""),
      })
      .strict(),
  );
  const result = await createOrganization(event, input.name, input.description);
  setResponseStatus(event, 201);
  return result;
});
