import { currentSession } from "../../lib/identity";
import { z } from "zod";
import { identityTransaction } from "../../lib/database";
import { credentials, insertPerson, preparePerson } from "../../lib/people";
import {
  audit,
  body,
  clientAddress,
  digest,
  fail,
  limited,
} from "../../lib/security";

export default defineEventHandler(async (event) => {
  const input = await body(
    event,
    z.union([
      credentials.extend({ token: z.string().min(40).max(100) }).strict(),
      z.object({ token: z.string().min(40).max(100) }).strict(),
    ]),
  );
  await limited(`accept:${clientAddress(event)}`, 10, 300);
  const person = "email" in input ? await preparePerson(input) : null;
  const session = await currentSession(event);
  let created = false;
  await identityTransaction(event.context.organization.id, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(50481501)");
    const invite = (
      await client.query(
        `SELECT id, email FROM forgia_invitation
      WHERE token_hash = $1 AND expires_at > clock_timestamp() AND accepted_at IS NULL AND revoked_at IS NULL FOR UPDATE`,
        [digest(input.token)],
      )
    ).rows[0];
    if (!invite || (person && invite.email !== person.email))
      fail(
        400,
        "Invito non valido per questa email, scaduto o già utilizzato.",
      );
    const existing = (
      await client.query('SELECT id FROM public."user" WHERE email=$1', [
        invite.email,
      ])
    ).rows[0];
    let personId: string;
    if (existing) {
      if (!session?.ready || session.user.id !== existing.id)
        fail(403, "Accedi con l’account invitato e completa la MFA.");
      const authenticated = await client.query(
        `SELECT 1 FROM public.session s JOIN public."user" u ON u.id=s."userId"
        WHERE s.id=$1 AND s."userId"=$2 AND s."expiresAt">clock_timestamp() AND s."mfaVerified" AND u."twoFactorEnabled"`,
        [session.sessionId, existing.id],
      );
      if (!authenticated.rowCount)
        fail(403, "Accedi con l’account invitato e completa la MFA.");
      personId = existing.id;
      await client.query(
        "INSERT INTO public.forgia_organization_member(organization_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
        [event.context.organization.id, personId],
      );
    } else {
      if (!person) fail(400, "Compila i dati per creare l’account.");
      await insertPerson(client, person, false, true);
      personId = person.id;
      created = true;
    }
    await client.query(
      "UPDATE forgia_invitation SET accepted_at = now() WHERE id = $1",
      [invite.id],
    );
    await audit(client, personId, "invitation.accepted", invite.id);
  });
  setResponseStatus(event, created ? 201 : 200);
  return { created };
});
