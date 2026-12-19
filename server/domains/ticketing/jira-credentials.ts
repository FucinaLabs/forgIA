import type pg from "pg";
import { z } from "zod";
import { getDatabase, getLockDatabase, transaction } from "../../lib/database";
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

function parseJiraCredential(
  encryptedKey: Buffer,
  systemId: string,
  actor: string,
): z.infer<typeof jiraCredentialSchema> {
  const scope = `${systemId}:${actor}`;
  try {
    return jiraCredentialSchema.parse(
      JSON.parse(decryptValue(encryptedKey, "ticketing-key", scope)),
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
}

export async function jiraCredential(
  db: pg.PoolClient,
  actor: string,
  systemId: string,
  refresh = true,
) {
  const row = (
    await db.query<{ key: Buffer }>(
      "SELECT key_encrypted AS key FROM forgia_ticketing_credential WHERE system_id=$1 AND person_id=$2",
      [systemId, actor],
    )
  ).rows[0];
  if (!row) fail(409, "Collega il tuo account Jira in Integrazioni.");
  const scope = `${systemId}:${actor}`;
  let credential = parseJiraCredential(row.key, systemId, actor);
  if (refresh && credential.expiresAt < Date.now() + 120000) {
    // Serialize concurrent OAuth refreshes via the dedicated lock pool so no org pool
    // connection is held across 15s remote token exchanges (avoids pool deadlock).
    const refreshed = await transaction(async (lockDb) => {
      await lockDb.query(
        "SELECT pg_advisory_xact_lock(50481503, hashtext($1))",
        [scope],
      );
      const currentState = await transaction(async (readDb) => {
        const locked = (
          await readDb.query<{ key: Buffer }>(
            "SELECT key_encrypted AS key FROM forgia_ticketing_credential WHERE system_id=$1 AND person_id=$2",
            [systemId, actor],
          )
        ).rows[0];
        if (!locked) fail(409, "Collega il tuo account Jira in Integrazioni.");
        return {
          credential: parseJiraCredential(locked.key, systemId, actor),
          key: locked.key,
        };
      }, getDatabase());
      if (currentState.credential.expiresAt >= Date.now() + 120000) {
        return currentState;
      }
      const current = currentState.credential;
      const started = Date.now();
      const jiraConfig = jiraConfiguration();
      let next: z.infer<typeof jiraCredentialSchema>;
      let nextKey: Buffer;
      try {
        const token = await jiraExchangeToken({
          ...jiraConfig,
          grant: "refresh_token",
          refreshToken: current.refresh,
        });
        next = {
          connectionId: current.connectionId,
          access: token.access,
          refresh: token.refresh,
          expiresAt: Date.now() + token.expiresIn * 1000,
          cloudId: current.cloudId,
        };
        nextKey = encryptValue(JSON.stringify(next), "ticketing-key", scope);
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
            omitted: [
              { field: "refreshToken", reason: "sensitive-credential" },
            ],
          },
          extraSecrets: [
            current.refresh,
            current.access,
            jiraConfig.clientSecret,
          ],
          error,
        });
        fail(
          409,
          "Il collegamento Jira è scaduto. Collega nuovamente il tuo account.",
        );
      }
      await transaction(async (writeDb) => {
        await writeDb.query(
          "UPDATE forgia_ticketing_credential SET key_encrypted=$3 WHERE system_id=$1 AND person_id=$2",
          [systemId, actor, nextKey],
        );
      }, getDatabase());
      return { credential: next, key: nextKey };
    }, getLockDatabase());
    credential = refreshed.credential;
    row.key = refreshed.key;
  }
  return {
    credentialRevision: credential.connectionId,
    key: credential.access,
    encryptedKey: row.key,
    apiUrl: `https://api.atlassian.com/ex/jira/${credential.cloudId}/rest/api/3/`,
  };
}
