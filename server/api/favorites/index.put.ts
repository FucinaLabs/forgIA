import { favoriteMutationSchema } from "../../../shared/schemas/favorites";
import { setFavorite } from "../../domains/favorites/service";
import { requireMember } from "../../lib/identity";
import { body, limited } from "../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, favoriteMutationSchema);
  await limited(`favorites:update:${actor.id}`, 60);
  return setFavorite(actor.id, input);
});
