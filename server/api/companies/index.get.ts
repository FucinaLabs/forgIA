import { requireMember } from "../../lib/identity";
import { listCompanies } from "../../domains/companies/service";
export default defineEventHandler(async (event) =>
  listCompanies((await requireMember(event)).id),
);
