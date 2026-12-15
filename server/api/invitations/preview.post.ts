import { z } from "zod";
import { getDatabase, getRootDatabase } from "../../lib/database";
import { body, clientAddress, digest, fail, limited } from "../../lib/security";

export default defineEventHandler(async (event) => {
  const input = await body(
    event,
    z.object({ token: z.string().min(40).max(100) }).strict(),
  );
  await limited(`preview:${clientAddress(event)}`, 30);
  const invite = (
    await getDatabase().query(
      `SELECT email, expires_at AS "expiresAt" FROM forgia_invitation
    WHERE token_hash = $1 AND expires_at > now() AND accepted_at IS NULL AND revoked_at IS NULL`,
      [digest(input.token)],
    )
  ).rows[0];
  if (!invite)
    fail(
      404,
      "Invito non valido, scaduto o già utilizzato. Chiedi un nuovo invito.",
    );
  const organizationName = (
    await getDatabase().query("SELECT name FROM forgia_instance WHERE id=1")
  ).rows[0].name;
  return {
    ...invite,
    existingAccount: Boolean(
      (
        await getRootDatabase().query(
          'SELECT id FROM public."user" WHERE email=$1',
          [invite.email],
        )
      ).rowCount,
    ),
    organizationName,
    companyName: organizationName,
  };
});
