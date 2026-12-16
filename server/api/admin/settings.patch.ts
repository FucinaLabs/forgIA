import { z } from "zod";
import { transaction } from "../../lib/database";
import { requireAdmin } from "../../lib/identity";
import { audit, body, fail } from "../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const input = await body(
    event,
    z
      .object({
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().trim().max(4000).optional(),
        invitationTtlHours: z.number().int().min(1).max(720).optional(),
      })
      .strict()
      .refine(
        (value) =>
          value.name !== undefined ||
          value.description !== undefined ||
          value.invitationTtlHours !== undefined,
      ),
  );
  await transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(50481501)");
    if (
      !(
        await client.query('SELECT "isAdmin" FROM "user" WHERE id = $1', [
          actor.id,
        ])
      ).rows[0]?.isAdmin
    )
      fail(403, "Permesso amministrativo revocato.");
    await client.query(
      "UPDATE forgia_instance SET name = coalesce($1,name), description = coalesce($2,description), invitation_ttl_hours = coalesce($3,invitation_ttl_hours) WHERE id = 1",
      [input.name, input.description, input.invitationTtlHours],
    );
    await audit(client, actor.id, "instance.settings.updated");
  });
  return { updated: true };
});
