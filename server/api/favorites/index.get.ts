import { listFavorites } from "../../domains/favorites/service";
import { requireMember } from "../../lib/identity";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return listFavorites(actor.id);
});
