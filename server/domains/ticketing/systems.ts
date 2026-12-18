import { randomUUID } from "node:crypto";
import type pg from "pg";
import { transaction, getDatabase } from "../../lib/database";
import { encryptValue, decryptValue } from "../../lib/encryption";
import { fail } from "../../lib/security";
import { assertGlobalCapability } from "../access/service";
import { lockProjects } from "../projects/policy";
import { ticketingProvider } from "./registry";
import { githubBase } from "./providers/github";
import { ticketingBase } from "./http";
import { jiraBase } from "./jira-http";
import { jiraCredential } from "./jira-credentials";
import { jiraIssueTypes } from "./providers/jira";
import type { TicketingProviderId } from "../../../shared/ticketing/providers";
import type { TicketingSystem } from "../../../shared/schemas/ticketing";
// Project administrators can choose a company system when associating their project.
// Read-only participants see only systems associated with a readable project.
const systemVisible = `(EXISTS(SELECT 1 FROM "user" u WHERE u.id=$2 AND u."isAdmin")
  OR EXISTS(SELECT 1 FROM forgia_client_manager WHERE person_id=$2)
  OR EXISTS(SELECT 1 FROM forgia_project_person pp JOIN forgia_project_participation part USING(project_id,person_id) WHERE pp.person_id=$2 AND pp.is_project_admin)
  OR EXISTS(SELECT 1 FROM forgia_ticketing_connection tc WHERE tc.system_id=s.id AND forgia_project_can_read(tc.project_id,$2)))`;
export async function systemContext(
  db: pg.PoolClient,
  actor: string,
  id: string,
  credential = true,
  refreshJira = true,
) {
  if (!(await db.query('SELECT 1 FROM "user" WHERE id=$1', [actor])).rowCount)
    fail(403, "Non hai accesso a questa organizzazione.");
  const row = (
    await db.query<{
      id: string;
      url: string;
      provider: string;
      revision: number;
      encryptedKey: Buffer | null;
    }>(
      `SELECT s.id::text,s.url,s.provider,s.revision,k.key_encrypted AS "encryptedKey" FROM forgia_ticketing_system s LEFT JOIN forgia_ticketing_credential k ON k.system_id=s.id AND k.person_id=$2 WHERE s.id=$1 AND ${systemVisible}`,
      [id, actor],
    )
  ).rows[0];
  if (!row) fail(404, "Sistema di ticketing non trovato.");
  if (credential && !row.encryptedKey)
    fail(
      409,
      row.provider === "jira"
        ? "Collega il tuo account Jira in Integrazioni."
        : "Collega la tua chiave API personale.",
    );
  if (row.provider === "jira" && credential)
    return { ...row, ...(await jiraCredential(db, actor, id, refreshJira)) };
  return {
    ...row,
    apiUrl: undefined as string | undefined,
    credentialRevision: undefined as string | undefined,
    key:
      row.encryptedKey && row.provider !== "jira"
        ? decryptValue(row.encryptedKey, "ticketing-key", `${row.id}:${actor}`)
        : "",
  };
}
export async function assertSystemCurrent(
  db: pg.PoolClient,
  actor: string,
  current: Awaited<ReturnType<typeof systemContext>>,
  credential = true,
) {
  const row = await systemContext(db, actor, current.id, credential, false);
  if (
    row.revision !== current.revision ||
    (credential &&
      (row.provider === "jira"
        ? row.credentialRevision !== current.credentialRevision
        : !row.encryptedKey?.equals(current.encryptedKey!)))
  )
    fail(409, "Il collegamento ticketing è cambiato. Aggiorna i dati.");
}
export async function listSystems(actor: string) {
  return transaction(async (db) => ({
    items: (
      await db.query<TicketingSystem>(
        `SELECT s.id::text,s.name,s.provider,s.url,s.revision,EXISTS(SELECT 1 FROM forgia_ticketing_credential WHERE system_id=s.id AND person_id=$1) AS "hasCredential",(SELECT count(DISTINCT project_id)::integer FROM forgia_ticketing_connection WHERE system_id=s.id AND forgia_project_can_read(project_id,$2)) AS connections FROM forgia_ticketing_system s WHERE ${systemVisible} ORDER BY s.name,s.id`,
        [actor, actor],
      )
    ).rows,
  }));
}
export async function createSystem(
  actor: string,
  input: { name: string; provider: TicketingProviderId; url: string },
) {
  ticketingProvider(input.provider);
  const url =
    input.provider === "github"
      ? githubBase(input.url)
      : input.provider === "jira"
        ? jiraBase(input.url)
        : ticketingBase(input.url);
  return transaction(async (db) => {
    await lockProjects(db);
    await assertGlobalCapability(db, actor, "ticketing.systems.manage");
    if (
      (
        await db.query(
          "SELECT 1 FROM forgia_ticketing_system WHERE provider=$1 AND url=$2",
          [input.provider, url],
        )
      ).rowCount
    )
      fail(
        409,
        "Questo sistema di ticketing è già configurato nell’organizzazione.",
      );
    const id = randomUUID();
    await db.query(
      "INSERT INTO forgia_ticketing_system(id,name,provider,url) VALUES($1,$2,$3,$4)",
      [id, input.name, input.provider, url],
    );
    await db.query(
      "INSERT INTO forgia_audit(actor_id,action,target_id) VALUES($1,'ticketing.system.created',$2)",
      [actor, id],
    );
    return { id };
  });
}
export async function saveSystemCredential(
  actor: string,
  id: string,
  key: string,
) {
  const database = getDatabase();
  const current = await transaction(
    (db) => systemContext(db, actor, id, false),
    database,
  );
  if (current.provider === "jira")
    fail(400, "Collega Jira tramite il login Atlassian.");
  await ticketingProvider(current.provider).identity({ ...current, key });
  return transaction(async (db) => {
    await lockProjects(db);
    await assertSystemCurrent(db, actor, current, false);
    await db.query(
      "INSERT INTO forgia_ticketing_credential(system_id,person_id,key_encrypted) VALUES($1,$2,$3) ON CONFLICT(system_id,person_id) DO UPDATE SET key_encrypted=EXCLUDED.key_encrypted",
      [id, actor, encryptValue(key, "ticketing-key", `${id}:${actor}`)],
    );
    await db.query(
      "INSERT INTO forgia_audit(actor_id,action,target_id) VALUES($1,'ticketing.credential.saved',$2)",
      [actor, id],
    );
    return { ok: true };
  }, database);
}
export async function removeSystem(
  actor: string,
  id: string,
  credentialOnly: boolean,
) {
  return transaction(async (db) => {
    await lockProjects(db);
    await systemContext(db, actor, id, false);
    await db.query(
      "DELETE FROM forgia_jira_oauth_login WHERE system_id=$1 AND owner_id=$2",
      [id, actor],
    );
    if (credentialOnly)
      await db.query(
        "DELETE FROM forgia_ticketing_credential WHERE system_id=$1 AND person_id=$2",
        [id, actor],
      );
    else {
      await assertGlobalCapability(db, actor, "ticketing.systems.manage");
      if (
        (
          await db.query(
            "SELECT 1 FROM forgia_ticketing_connection WHERE system_id=$1",
            [id],
          )
        ).rowCount
      )
        fail(409, "Scollega prima questo sistema da tutti i progetti.");
      await db.query("DELETE FROM forgia_ticketing_system WHERE id=$1", [id]);
    }
    await db.query(
      "INSERT INTO forgia_audit(actor_id,action,target_id) VALUES($1,$2,$3)",
      [
        actor,
        credentialOnly
          ? "ticketing.credential.removed"
          : "ticketing.system.removed",
        id,
      ],
    );
    return { ok: true };
  });
}
export async function externalProjects(
  actor: string,
  id: string,
  input: { q: string; page: number },
) {
  const database = getDatabase();
  const current = await transaction(
    (db) => systemContext(db, actor, id),
    database,
  );
  const result = await ticketingProvider(current.provider).projects(
    current,
    input,
  );
  await transaction(async (db) => {
    await lockProjects(db);
    await assertSystemCurrent(db, actor, current);
  }, database);
  return result;
}
export async function externalIssueTypes(
  actor: string,
  id: string,
  externalProject: string,
) {
  const database = getDatabase();
  const current = await transaction(
    (db) => systemContext(db, actor, id),
    database,
  );
  if (current.provider !== "jira") fail(400, "Sistema Jira non valido.");
  const items = await jiraIssueTypes({ ...current, externalProject });
  await transaction(async (db) => {
    await lockProjects(db);
    await assertSystemCurrent(db, actor, current);
  }, database);
  return { items };
}
