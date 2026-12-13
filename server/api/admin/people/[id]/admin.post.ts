import { z } from "zod";
import { transaction } from "../../../../lib/database";
import { requireInstallationAdmin } from "../../../../lib/identity";
import { auditInstallation, body, fail } from "../../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireInstallationAdmin(event);
  const input = await body(event, z.object({ isAdmin: z.boolean() }).strict());
  const id = getRouterParam(event, "id")!;
  if (id === actor.id && !input.isAdmin)
    fail(400, "Non puoi rimuovere il tuo profilo amministratore.");
  await transaction(async (client) => {
    // All global privilege changes serialize; recheck the actor inside the same transaction.
    await client.query("SELECT pg_advisory_xact_lock(50481501)");
    if (
      !(
        await client.query(
          'SELECT "isAdmin" FROM public."user" WHERE id = $1',
          [actor.id],
        )
      ).rows[0]?.isAdmin
    )
      fail(403, "Permesso amministrativo revocato.");
    const changed = await client.query(
      'UPDATE public."user" SET "isAdmin" = $1, "updatedAt" = now() WHERE id = $2 AND "isAdmin" IS DISTINCT FROM $1 RETURNING id',
      [input.isAdmin, id],
    );
    if (!changed.rowCount)
      fail(409, "Persona inesistente o profilo già aggiornato.");
    await auditInstallation(
      client,
      actor.id,
      input.isAdmin ? "admin.granted" : "admin.revoked",
      id,
    );
  });
  return { updated: true };
});
