import { requireMember } from "../../lib/identity";
import { listAi } from "../../domains/ai/service";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return listAi(actor.id);
});
