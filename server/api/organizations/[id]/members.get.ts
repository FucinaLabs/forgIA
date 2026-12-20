import { z } from "zod";
import { getRootDatabase } from "../../../lib/database";
import { requireInstallationAdmin } from "../../../lib/identity";
import { fail } from "../../../lib/security";
export default defineEventHandler(async (event) => {
  await requireInstallationAdmin(event);
  const id = getRouterParam(event, "id");
  if (!z.uuid().safeParse(id).success) fail(400, "Organizzazione non valida.");
  if (
    !(
      await getRootDatabase().query(
        "SELECT id FROM public.forgia_serving_organization WHERE id=$1",
        [id],
      )
    ).rowCount
  )
    fail(404, "Organizzazione non disponibile.");
  return (
    await getRootDatabase().query(
      `SELECT u.id,u.name,u.email,m.is_admin AS "isAdmin",u."isAdmin" AS "isInstallationAdmin"
    FROM public.forgia_organization_member m JOIN public."user" u ON u.id=m.person_id
    WHERE m.organization_id=$1 AND u.id NOT LIKE 'preview:%' ORDER BY u.name,u.id`,
      [id],
    )
  ).rows;
});
