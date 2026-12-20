import { z } from "zod";
import { body, auditInstallation, fail } from "../../../lib/security";
import { installationCommand } from "../../../domains/organizations/service";
import { requireInstallationAdmin } from "../../../lib/identity";
export default defineEventHandler(async (event) => {
  const actor = await requireInstallationAdmin(event);
  const id = getRouterParam(event, "id");
  if (!z.uuid().safeParse(id).success) fail(400, "Organizzazione non valida.");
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
        await client.query(
          "SELECT id FROM public.forgia_serving_organization WHERE id=$1",
          [id],
        )
      ).rowCount
    )
      fail(404, "Organizzazione non disponibile.");
    const person = (
      await client.query(
        "SELECT id FROM public.\"user\" WHERE email=$1 AND id NOT LIKE 'preview:%'",
        [input.email],
      )
    ).rows[0];
    if (!person)
      fail(
        404,
        "Persona non trovata. Invia un invito dall’organizzazione selezionata.",
      );
    if (input.expectedIsAdmin !== undefined) {
      const current = await client.query<{ is_admin: boolean }>(
        "SELECT is_admin FROM public.forgia_organization_member WHERE organization_id=$1 AND person_id=$2",
        [id, person.id],
      );
      if ((current.rows[0]?.is_admin ?? false) !== input.expectedIsAdmin)
        fail(409, "La nomina è cambiata. Ricarica e riprova.");
    }
    await client.query(
      `INSERT INTO public.forgia_organization_member(organization_id,person_id,is_admin) VALUES($1,$2,$3)
      ON CONFLICT(organization_id,person_id) DO UPDATE SET is_admin=EXCLUDED.is_admin`,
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
