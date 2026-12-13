import { clientFieldsSchema } from "../../../shared/schemas/clients";
import { createClient } from "../../domains/clients/service";
import { requireMember } from "../../lib/identity";
import { body, limited } from "../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, clientFieldsSchema);
  await limited(`clients:create:${actor.id}`, 30);
  const result = await createClient(actor.id, input);
  setResponseStatus(event, 201);
  return result;
});
