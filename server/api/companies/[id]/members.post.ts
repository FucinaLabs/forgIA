import { z } from "zod";
import { body, auditInstallation, fail } from "../../../lib/security";
import { installationCommand } from "../../../domains/companies/service";
import { requireInstallationAdmin } from "../../../lib/identity";
export default defineEventHandler(async (event) => {
  const actor = await requireInstallationAdmin(event);
  const id = getRouterParam(event, "id");
  if (!z.uuid().safeParse(id).success) fail(400, "Azienda non valida.");
  const input = await body(
    event,
    z
      .object({
        email: z.email().trim().toLowerCase().max(254),
        isAdmin: z.boolean(),
        expectedIsAdmin: z.boolean().optional(),
      })
      .strict(),
  );
  await installationCommand(event, async (client) => {
    if (
      !(
        await client.query("SELECT id FROM public.forgia_company WHERE id=$1", [
          id,
        ])
      ).rowCount
    )
      fail(404, "Azienda non disponibile.");
    const person = (
      await client.query('SELECT id FROM public."user" WHERE email=$1', [
        input.email,
      ])
    ).rows[0];
    if (!person)
      fail(
        404,
        "Persona non trovata. Invia un invito dall’azienda selezionata.",
      );
    if (input.expectedIsAdmin !== undefined) {
      const current = await client.query<{ is_admin: boolean }>(
        "SELECT is_admin FROM public.forgia_company_member WHERE company_id=$1 AND person_id=$2",
        [id, person.id],
      );
      if ((current.rows[0]?.is_admin ?? false) !== input.expectedIsAdmin)
        fail(409, "La nomina è cambiata. Ricarica e riprova.");
    }
    await client.query(
      `INSERT INTO public.forgia_company_member(company_id,person_id,is_admin) VALUES($1,$2,$3)
      ON CONFLICT(company_id,person_id) DO UPDATE SET is_admin=EXCLUDED.is_admin`,
      [id, person.id, input.isAdmin],
    );
    await auditInstallation(
      client,
      actor.id,
      input.isAdmin ? "company.admin.granted" : "company.member.updated",
      `${id}:${person.id}`,
    );
  });
  return { updated: true };
});
