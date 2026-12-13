import { getAuth } from "./auth";
import { getLockDatabase, transaction } from "./database";

export async function continueMfaEnrollment(request: Request, userId: string) {
  return transaction(async (client) => {
    // Serialize first creation and resumption across tabs and server instances.
    await client.query("SELECT pg_advisory_xact_lock(50481502, hashtext($1))", [
      userId,
    ]);
    const state = (
      await client.query(
        `
      SELECT t.id, t.verified, u."twoFactorEnabled"
      FROM "user" u LEFT JOIN "twoFactor" t ON t."userId" = u.id WHERE u.id = $1`,
        [userId],
      )
    ).rows[0];

    // Activation updates the account and factor in separate library writes.
    // Once either is enabled, another tab must never replace that factor.
    if (state?.twoFactorEnabled || (state?.id && state.verified !== false)) {
      return {
        response: Response.json(
          {
            code: "TOTP_ALREADY_ENABLED",
            message: "L’autenticatore è già configurato.",
          },
          { status: 400 },
        ),
        resumed: false,
      };
    }

    if (!state?.id) {
      return { response: await getAuth().handler(request), resumed: false };
    }

    // The library authenticates the session, checks the password and rate-limits this request.
    // This internal path is deliberately absent from the public endpoint allowlist.
    const uriURL = new URL(request.url);
    uriURL.pathname = "/api/auth/two-factor/get-totp-uri";
    const response = await getAuth().handler(new Request(uriURL, request));
    if (!response.ok) return { response, resumed: false };

    const { totpURI } = (await response.json()) as { totpURI: string };
    // The user ID comes from the authenticated session, never from the submitted body.
    const { backupCodes } = await getAuth().api.viewBackupCodes({
      body: { userId },
    });
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return {
      response: new Response(
        JSON.stringify({ method: "totp", totpURI, backupCodes }),
        { status: 200, headers },
      ),
      resumed: true,
    };
  }, getLockDatabase());
}
