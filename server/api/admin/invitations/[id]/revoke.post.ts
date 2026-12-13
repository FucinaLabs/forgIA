import { z } from "zod";
import { transaction } from "../../../../lib/database";
import { requireAdmin } from "../../../../lib/identity";
import { audit, body, fail } from "../../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  await body(event, z.object({}).strict());
  const id = z.uuid().safeParse(getRouterParam(event, "id"));
  if (!id.success) fail(400, "Invito non valido.");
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
    const result = await client.query(
      "UPDATE forgia_invitation SET revoked_at = now() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp() RETURNING id",
      [id.data],
    );
    if (!result.rowCount)
      fail(409, "L’invito non è più in attesa di accettazione.");
    await audit(client, actor.id, "invitation.revoked", id.data);
  });
  return { revoked: true };
});
