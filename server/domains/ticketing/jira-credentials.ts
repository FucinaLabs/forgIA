import type pg from "pg";
import { z } from "zod";
import { getConfig } from "../../lib/config";
import { decryptValue, encryptValue } from "../../lib/encryption";
import { fail } from "../../lib/security";
import { jiraExchangeToken } from "./jira-oauth";
import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";

const jiraCredentialSchema = z.object({
  access: z.string().min(1).max(8192),
  refresh: z.string().min(1).max(8192),
  expiresAt: z.number().int().positive(),
  cloudId: z.uuid(),
  connectionId: z.uuid(),
});

export function jiraConfiguration() {
  const clientId = process.env.FORGIA_JIRA_CLIENT_ID;
  const clientSecret = process.env.FORGIA_JIRA_CLIENT_SECRET;
  if (!clientId || !clientSecret)
    fail(
      503,
      "Il login Jira non è configurato nell’installazione. Contatta l’amministratore.",
    );
  return {
    clientId,
    clientSecret,
    redirectUri: `${getConfig().url}/api/ticketing/jira/callback`,
  };
}

export async function jiraCredential(
  db: pg.PoolClient,
  actor: string,
  systemId: string,
) {
  const row = (
    await db.query<{ key: Buffer }>(
      "SELECT key_encrypted AS key FROM forgia_ticketing_credential WHERE system_id=$1 AND person_id=$2 FOR UPDATE",
      [systemId, actor],
    )
  ).rows[0];
  if (!row) fail(409, "Collega il tuo account Jira in Integrazioni.");
  const scope = `${systemId}:${actor}`;
  let credential: z.infer<typeof jiraCredentialSchema>;
  try {
    credential = jiraCredentialSchema.parse(
      JSON.parse(decryptValue(row.key, "ticketing-key", scope)),
    );
  } catch (error) {
    recordDiagnostic({
      source: "server",
      kind: "handled",
      referenceId: systemId,
      event: "jira-credential-failed",
      category: failureCategory(error),
      summary: "Decifratura o validazione credenziale Jira non riuscita",
      operation: {
        area: "ticketing",
        name: "jira.credential.decrypt",
        step: "decrypt",
        targetType: "ticketing_system",
        targetId: systemId,
      },
      external: {
        service: "ticketing",
        provider: "Jira",
        operation: "decrypt",
      },
      input: {
        fields: { systemId },
        omitted: [{ field: "credential", reason: "sensitive-credential" }],
      },
      error,
    });
    fail(
      409,
      "Il collegamento Jira è scaduto. Collega nuovamente il tuo account.",
    );
  }
  if (credential.expiresAt < Date.now() + 120000) {
    const started = Date.now();
    const jiraConfig = jiraConfiguration();
    try {
      const token = await jiraExchangeToken({
        ...jiraConfig,
        grant: "refresh_token",
        refreshToken: credential.refresh,
      });
      credential = {
        connectionId: credential.connectionId,
        access: token.access,
        refresh: token.refresh,
        expiresAt: Date.now() + token.expiresIn * 1000,
        cloudId: credential.cloudId,
      };
      row.key = encryptValue(
        JSON.stringify(credential),
        "ticketing-key",
        scope,
      );
      await db.query(
        "UPDATE forgia_ticketing_credential SET key_encrypted=$3 WHERE system_id=$1 AND person_id=$2",
        [systemId, actor, row.key],
      );
    } catch (error) {
      recordDiagnostic({
        source: "server",
        kind: "handled",
        referenceId: systemId,
        event: "jira-credential-failed",
        category: failureCategory(error),
        summary: "Rinnovo token OAuth Jira non riuscito",
        operation: {
          area: "ticketing",
          name: "jira.credential.refresh",
          step: "refresh-token",
          targetType: "ticketing_system",
          targetId: systemId,
          durationMs: Date.now() - started,
        },
        external: {
          service: "oauth",
          provider: "Jira",
          operation: "refresh_token",
        },
        input: {
          fields: { systemId },
          omitted: [{ field: "refreshToken", reason: "sensitive-credential" }],
        },
        extraSecrets: [
          credential.refresh,
          credential.access,
          jiraConfig.clientSecret,
        ],
        error,
      });
      fail(
        409,
        "Il collegamento Jira è scaduto. Collega nuovamente il tuo account.",
      );
    }
  }
  return {
    credentialRevision: credential.connectionId,
    key: credential.access,
    encryptedKey: row.key,
    apiUrl: `https://api.atlassian.com/ex/jira/${credential.cloudId}/rest/api/3/`,
  };
}
