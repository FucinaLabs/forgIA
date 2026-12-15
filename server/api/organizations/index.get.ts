import { requireMember } from "../../lib/identity";
import { listOrganizations } from "../../domains/organizations/service";
export default defineEventHandler(async (event) =>
  listOrganizations((await requireMember(event)).id),
);
