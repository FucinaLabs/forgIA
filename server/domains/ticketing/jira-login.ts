import { randomBytes, randomUUID } from "node:crypto";
import { getDatabase, transaction } from "../../lib/database";
import { encryptValue } from "../../lib/encryption";
import { digest, fail } from "../../lib/security";
import { lockProjects } from "../projects/policy";
import { systemContext } from "./systems";
import { jiraConfiguration } from "./jira-credentials";
import {
  jiraAccessibleResources,
  jiraAuthorizationUrl,
  jiraCloudId,
  jiraExchangeToken,
} from "./jira-oauth";
import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";

export async function startJiraLogin(
  actor: string,
  systemId: string,
  sessionId: string,
) {
  const config = jiraConfiguration();
  const state = randomBytes(32).toString("hex"),
    id = randomUUID();
  await transaction(async (db) => {
    await lockProjects(db);
    const system = await systemContext(db, actor, systemId, false);
    if (system.provider !== "jira") fail(400, "Sistema Jira non valido.");
    await db.query(
      "DELETE FROM forgia_jira_oauth_login WHERE expires_at<now() OR (owner_id=$1 AND system_id=$2)",
      [actor, systemId],
    );
    await db.query(
      "INSERT INTO forgia_jira_oauth_login(id,state_hash,owner_id,system_id,system_revision,session_hash) VALUES($1,$2,$3,$4,$5,$6)",
      [id, digest(state), actor, systemId, system.revision, digest(sessionId)],
    );
  });
  return { id, url: jiraAuthorizationUrl({ ...config, state }) };
}

export async function jiraLoginStatus(
  actor: string,
  systemId: string,
  sessionId: string,
  id: string,
  cancel: boolean,
) {
  return transaction(async (db) => {
    await systemContext(db, actor, systemId, false);
    const row = (
      await db.query<{ state: string }>(
        "SELECT state FROM forgia_jira_oauth_login WHERE id=$1 AND system_id=$2 AND owner_id=$3 AND session_hash=$4 AND expires_at>now()",
        [id, systemId, actor, digest(sessionId)],
      )
    ).rows[0];
    if (cancel)
      await db.query(
        "DELETE FROM forgia_jira_oauth_login WHERE id=$1 AND owner_id=$2 AND session_hash=$3",
        [id, actor, digest(sessionId)],
      );
    return { state: cancel ? "cancelled" : (row?.state ?? "expired") };
  });
}

export async function finishJiraLogin(
  actor: string,
  sessionId: string,
  state: string,
  code?: string,
) {
  const database = getDatabase();
  const pending = await transaction(async (db) => {
    await lockProjects(db);
    const row = (
      await db.query<{ id: string; systemId: string; systemRevision: number }>(
        "UPDATE forgia_jira_oauth_login SET state='exchanging' WHERE state_hash=$1 AND owner_id=$2 AND session_hash=$3 AND state='pending' AND expires_at>now() RETURNING id,system_id::text AS \"systemId\",system_revision AS \"systemRevision\"",
        [digest(state), actor, digest(sessionId)],
      )
    ).rows[0];
    if (!row) fail(409, "Accesso Jira scaduto. Avvia un nuovo collegamento.");
    return row;
  }, database);
  const started = Date.now();
  let step = "verify-system";
  try {
    const system = await transaction(
      (db) => systemContext(db, actor, pending.systemId, false),
      database,
    );
    if (
      system.provider !== "jira" ||
      system.revision !== pending.systemRevision
    )
      throw new Error("changed");
    if (!code) throw new Error("denied");
    step = "exchange-token";
    const jiraConfig = jiraConfiguration();
    const token = await jiraExchangeToken({
      ...jiraConfig,
      grant: "authorization_code",
      code,
    });
    step = "accessible-resources";
    const resources = await jiraAccessibleResources(token.access);
    step = "match-site";
    const cloudId = jiraCloudId(resources, system.url);
    step = "save-credential";
    const encrypted = encryptValue(
      JSON.stringify({
        access: token.access,
        refresh: token.refresh,
        expiresAt: Date.now() + token.expiresIn * 1000,
        cloudId,
        connectionId: randomUUID(),
      }),
      "ticketing-key",
      `${pending.systemId}:${actor}`,
    );
    await transaction(async (db) => {
      await lockProjects(db);
      const current = await systemContext(db, actor, pending.systemId, false);
      if (
        current.revision !== pending.systemRevision ||
        current.provider !== "jira"
      )
        fail(409, "Il collegamento ticketing è cambiato. Aggiorna i dati.");
      const update = await db.query(
        "UPDATE forgia_jira_oauth_login SET state='connected' WHERE id=$1 AND state='exchanging' AND expires_at>now()",
        [pending.id],
      );
      if (!update.rowCount)
        fail(409, "Accesso Jira scaduto. Avvia un nuovo collegamento.");
      await db.query(
        "INSERT INTO forgia_ticketing_credential(system_id,person_id,key_encrypted) VALUES($1,$2,$3) ON CONFLICT(system_id,person_id) DO UPDATE SET key_encrypted=EXCLUDED.key_encrypted",
        [pending.systemId, actor, encrypted],
      );
      await db.query(
        "INSERT INTO forgia_audit(actor_id,action,target_id) VALUES($1,'ticketing.credential.saved',$2)",
        [actor, pending.systemId],
      );
    }, database);
    return true;
  } catch (error) {
    recordDiagnostic({
      source: "server",
      kind: "handled",
      referenceId: pending.id,
      event: "jira-oauth-failed",
      category: failureCategory(error),
      summary: `Collegamento OAuth Jira non riuscito nella fase ${step}`,
      operation: {
        area: "ticketing",
        name: "jira.oauth.callback",
        step,
        targetType: "ticketing_system",
        targetId: pending.systemId,
        durationMs: Date.now() - started,
      },
      external: { service: "oauth", provider: "Jira", operation: step },
      input: {
        fields: { systemId: pending.systemId },
        omitted: [
          { field: "oauthCode/tokens", reason: "sensitive-credential" },
        ],
      },
      extraSecrets: [
        ...(code ? [code] : []),
        process.env.FORGIA_JIRA_CLIENT_SECRET || "",
      ],
      error,
    });
    await database.query(
      "UPDATE forgia_jira_oauth_login SET state='failed' WHERE id=$1 AND state='exchanging'",
      [pending.id],
    );
    return false;
  }
}
