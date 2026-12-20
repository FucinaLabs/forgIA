import { getAuth } from "../../lib/auth";
import { getRootDatabase, transaction } from "../../lib/database";
import { currentSession, rawSession, requireMember } from "../../lib/identity";
import { continueMfaEnrollment } from "../../lib/mfa-enrollment";
import {
  recordDiagnostic,
  setDiagnosticInput,
  setDiagnosticOperation,
} from "../../domains/audit/diagnostics";
import {
  auditInstallation,
  checkOrigin,
  clientAddress,
  fail,
  jsonBody,
  limited,
} from "../../lib/security";

const paths = new Map([
  ["/sign-in/email", "POST"],
  ["/sign-out", "POST"],
  ["/get-session", "GET"],
  ["/two-factor/enable", "POST"],
  ["/two-factor/verify-totp", "POST"],
  ["/two-factor/verify-backup-code", "POST"],
  ["/two-factor/generate-backup-codes", "POST"],
]);

export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname.slice("/api/auth".length);
  if (paths.get(path) !== event.method)
    fail(404, "Operazione non disponibile.");
  setDiagnosticOperation(event, {
    area: "auth",
    name: `auth${path.replaceAll("/", ".")}`,
    step: "validate",
  });
  const headers = new Headers(
    getRequestHeaders(event) as Record<string, string>,
  );
  headers.set("x-forgia-client-ip", clientAddress(event));
  let input: Record<string, unknown> | undefined;
  if (event.method === "POST") {
    checkOrigin(event);
    if (!headers.get("content-type")?.startsWith("application/json"))
      fail(415, "Inviare dati JSON.");
    input = await jsonBody(event);
    setDiagnosticInput(
      event,
      {
        hasEmail: typeof input.email === "string" && input.email.length > 0,
        hasPassword:
          typeof input.password === "string" && input.password.length > 0,
      },
      [],
    );
    if (
      input!.trustDevice ||
      input!.disableSession ||
      (path === "/two-factor/enable" &&
        input!.method &&
        input!.method !== "totp")
    ) {
      fail(400, "ForgIA richiede sempre la verifica con il secondo fattore.");
    }
    if (path === "/sign-in/email") {
      await limited(`signin-address:${clientAddress(event)}`, 10, 60);
      if (typeof input!.email === "string")
        input!.email = input!.email.trim().toLowerCase();
      await limited(`signin:${String(input!.email).slice(0, 254)}`, 15, 300);
    }
  }
  let actor: string | undefined;
  if (["/sign-out", "/two-factor/enable"].includes(path))
    actor = (await rawSession(event))?.user.id;
  if (path === "/two-factor/verify-backup-code") {
    const pending = await currentSession(event);
    if (pending && !pending.user.twoFactorEnabled)
      fail(403, "Verifica prima il codice dell’app autenticatore.");
  }
  if (path === "/two-factor/generate-backup-codes")
    actor = (await requireMember(event)).id;
  setDiagnosticOperation(event, {
    step: "better-auth",
    ...(actor ? { actorId: actor, actorType: "user" } : {}),
  });
  const request = new Request(getRequestURL(event), {
    method: event.method,
    headers,
    body: input ? JSON.stringify(input) : undefined,
  });
  const enrollment =
    path === "/two-factor/enable" && actor
      ? await continueMfaEnrollment(request, actor)
      : null;
  const response = enrollment?.response ?? (await getAuth().handler(request));
  if (response.status >= 500) {
    recordDiagnostic({
      source: "server",
      kind: "unexpected",
      referenceId:
        typeof event.context.forgiaRequestId === "string"
          ? event.context.forgiaRequestId
          : undefined,
      event: "auth-server-error",
      category: "http-response",
      summary: `Errore interno autenticazione su ${path} (HTTP ${response.status})`,
      operation: {
        area: "auth",
        name: `auth${path.replaceAll("/", ".")}`,
        step: "better-auth",
      },
      external: {
        service: "better-auth",
        endpoint: `/api/auth${path}`,
        status: response.status,
      },
      organizationId: null,
    });
  }
  if (
    response.ok &&
    ["/two-factor/verify-totp", "/two-factor/verify-backup-code"].includes(path)
  ) {
    // Enrollment rotates the cookie but the plugin's JSON may still contain the old token.
    // Resolve the session that the browser actually receives, rather than trusting that JSON.
    const cookies = new Map(
      (headers.get("cookie") || "")
        .split(";")
        .filter(Boolean)
        .map((cookie) => {
          const index = cookie.indexOf("=");
          return [
            cookie.slice(0, index).trim(),
            cookie.slice(index + 1),
          ] as const;
        }),
    );
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";", 1)[0]!;
      const index = pair.indexOf("=");
      cookies.set(pair.slice(0, index), pair.slice(index + 1));
    }
    const verifiedHeaders = new Headers(headers);
    verifiedHeaders.set(
      "cookie",
      [...cookies].map(([key, value]) => `${key}=${value}`).join("; "),
    );
    const verified = await getAuth().api.getSession({
      headers: verifiedHeaders,
    });
    if (verified) {
      await transaction(async (client) => {
        const updated = await client.query(
          `UPDATE session SET "mfaVerified" = true
          WHERE token = $1 AND "userId" = $2 AND EXISTS (
            SELECT 1 FROM "user" u JOIN "twoFactor" t ON t."userId" = u.id
            WHERE u.id = $2 AND u."twoFactorEnabled" = true AND t.verified = true
          ) RETURNING "userId"`,
          [verified.session.token, verified.user.id],
        );
        if (updated.rowCount)
          await auditInstallation(
            client,
            verified.user.id,
            path.endsWith("verify-totp")
              ? "auth.totp.verified"
              : "auth.recovery.used",
          );
      }, getRootDatabase());
    }
  }
  if (response.ok && actor) {
    const actions: Record<string, string> = {
      "/sign-out": "auth.signed-out",
      "/two-factor/enable": enrollment?.resumed
        ? "auth.enrollment.resumed"
        : "auth.enrollment.started",
      "/two-factor/generate-backup-codes": "auth.recovery.regenerated",
    };
    await auditInstallation(getRootDatabase(), actor, actions[path]!);
  }
  if (path === "/sign-in/email") {
    const person = (
      await getRootDatabase().query('SELECT id FROM "user" WHERE email = $1', [
        String(input?.email).slice(0, 254),
      ])
    ).rows[0];
    await auditInstallation(
      getRootDatabase(),
      response.ok ? person?.id || null : null,
      response.ok ? "auth.password.verified" : "auth.password.failed",
      person?.id,
    );
  }
  return response;
});
