import { getRequestHeaders, type H3Event } from "h3";
import { getAuth } from "./auth";
import { getRootDatabase } from "./database";
import { fail } from "./security";
import type { Person } from "../../shared/types/identity";
import { activePreview } from "../domains/access/impersonation";

export async function rawSession(event: H3Event) {
  const session = await getAuth().api.getSession({
    headers: new Headers(getRequestHeaders(event) as Record<string, string>),
  });
  if (!session) return null;
  // Re-read authorization from the DB, including per-session MFA. Never authorize from a cached cookie.
  const result = await getRootDatabase().query<
    Person & { mfaVerified: boolean }
  >(
    `
    SELECT u.id, u.name, u.email, u."isAdmin", u."isAdmin" AS "isInstallationAdmin", u."twoFactorEnabled", s."mfaVerified"
    FROM "user" u JOIN session s ON s."userId" = u.id
    WHERE s.id = $1 AND s."expiresAt" > now()`,
    [session.session.id],
  );
  const user = result.rows[0];
  if (user && event.context.company) {
    const membership = (
      await getRootDatabase().query(
        "SELECT is_admin FROM public.forgia_company_member WHERE company_id=$1 AND person_id=$2",
        [event.context.company.id, user.id],
      )
    ).rows[0];
    event.context.companyMember =
      user.isInstallationAdmin || Boolean(membership);
    user.isAdmin = user.isInstallationAdmin || membership?.is_admin === true;
  }
  return user
    ? {
        user,
        sessionId: session.session.id,
        ready: user.mfaVerified && user.twoFactorEnabled,
      }
    : null;
}

export async function currentSession(event: H3Event): Promise<
  | (NonNullable<Awaited<ReturnType<typeof rawSession>>> & {
      preview?: {
        actor: Person;
        targetId: string;
        mode: "user" | "role";
        roleName?: string;
      };
    })
  | null
> {
  const actual = await rawSession(event);
  if (!actual?.ready) return actual;
  const preview = await activePreview(actual.sessionId);
  if (!preview) return actual;
  if (preview.actorId !== actual.user.id || !actual.user.isAdmin)
    fail(403, "Sessione di impersonazione non valida. Torna al tuo account.");
  if (event.context.company?.id !== preview.companyId)
    fail(403, "Torna al tuo account prima di cambiare azienda.");
  const person = (
    await getRootDatabase().query<Person & { mfaVerified: boolean }>(
      `
    SELECT u.id,u.name,u.email,(u."isAdmin" OR m.is_admin) AS "isAdmin",
      u."isAdmin" AS "isInstallationAdmin",u."twoFactorEnabled",true AS "mfaVerified"
    FROM public."user" u LEFT JOIN public.forgia_company_member m
      ON m.person_id=u.id AND m.company_id=$2
    WHERE u.id=$1 AND (u."isAdmin" OR m.person_id IS NOT NULL)`,
      [preview.targetId, preview.companyId],
    )
  ).rows[0];
  if (!person || !person.twoFactorEnabled)
    fail(
      403,
      "L'utente non ha più accesso a questa azienda. Torna al tuo account.",
    );
  event.context.companyMember = true;
  return {
    ...actual,
    user: person,
    preview: {
      actor: actual.user,
      targetId: person.id,
      mode: preview.mode,
      roleName: preview.roleName,
    },
  };
}

export async function requireMember(event: H3Event) {
  const session = await currentSession(event);
  if (!session) fail(401, "Accedi per continuare.");
  if (!session.ready)
    fail(403, "Completa la verifica MFA prima di continuare.");
  if (event.context.company && !event.context.companyMember)
    fail(403, "Non hai accesso a questa azienda.");
  return session.user;
}

export async function requireAdmin(event: H3Event) {
  const user = await requireMember(event);
  if (!user.isAdmin)
    fail(403, "Questa operazione richiede un amministratore di ForgIA.");
  return user;
}

export async function requireInstallationAdmin(event: H3Event) {
  const user = await requireMember(event);
  if (!user.isInstallationAdmin)
    fail(403, "Questa operazione richiede un amministratore di ForgIA.");
  return user;
}
