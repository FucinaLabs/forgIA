import { z } from "zod";
import { body } from "../../lib/security";
import { createCompany } from "../../domains/companies/service";
export default defineEventHandler(async (event) => {
  const input = await body(
    event,
    z.object({ name: z.string().trim().min(1).max(120) }).strict(),
  );
  const result = await createCompany(event, input.name);
  setResponseStatus(event, 201);
  return result;
});
