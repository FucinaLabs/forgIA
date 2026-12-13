import { requireMember } from "../../../lib/identity";
import { listSystems } from "../../../domains/ticketing/systems";
export default defineEventHandler(async (event) =>
  listSystems((await requireMember(event)).id),
);
