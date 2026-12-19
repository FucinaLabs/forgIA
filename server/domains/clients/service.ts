import { randomUUID } from "node:crypto";
import type pg from "pg";
import {
  deleteEncryptedLogoFile,
  resolveLogoContent,
  runWithLogoFile,
} from "../../lib/file-storage";
import {
  clientCapabilityIds,
  type ClientCapabilityId,
} from "../../../shared/access/clients";
import type {
  ClientAccess,
  ClientAccessInput,
  ClientFields,
  ClientList,
  ClientListInput,
  ClientPerson,
  ClientRecord,
  ClientUpdateInput,
} from "../../../shared/types/clients";
import { currentOrganizationId, transaction } from "../../lib/database";
import { recordDiagnostic } from "../audit/diagnostics";
import { audit, fail } from "../../lib/security";
import { assertGlobalCapability, readGlobalAccess } from "../access/service";
import { assertRequestSection } from "../access/section";

// Client authorization is independent of global creation rights. These fragments
// are shared by detail and list queries so inaccessible rows never reach a DTO.
const capabilitiesSql = `COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM forgia_client_capability
    WHERE id=ANY($3::text[]) AND forgia_client_has_capability(c.id, actor.id, id)), '[]'::jsonb)`;
export const clientVisibleSql = `(actor."isAdmin" OR (c.deleted_at IS NULL AND EXISTS (
  SELECT 1 FROM forgia_project p JOIN forgia_project_participation pp ON pp.project_id = p.id
  WHERE p.client_id = c.id AND pp.person_id = actor.id)) OR EXISTS (
  SELECT 1 FROM forgia_client_capability cc WHERE forgia_client_has_capability(c.id, actor.id, cc.id)
  AND (c.deleted_at IS NULL OR cc.id IN ('client.restore', 'client.purge'))))`;
const selectSql = `SELECT c.id::text, c.name, c.description, c.revision, c.deleted_at AS "deletedAt", EXISTS (SELECT 1 FROM forgia_client_photo photo WHERE photo.client_id=c.id) AS "hasPhoto",
  ${capabilitiesSql} AS capabilities FROM forgia_client c CROSS JOIN "user" actor`;

export async function readClient(
  db: pg.PoolClient,
  actorId: string,
  id: string,
): Promise<ClientRecord> {
  const row = (
    await db.query<ClientRecord>(
      `${selectSql}
    WHERE actor.id = $1 AND c.id = $2 AND ${clientVisibleSql}`,
      [actorId, id, [...clientCapabilityIds]],
    )
  ).rows[0];
  if (!row) fail(404, "Cliente non trovato.");
  return row;
}
function assertCapability(
  client: ClientRecord,
  capability: ClientCapabilityId,
) {
  if (!client.capabilities.includes(capability))
    fail(403, "Il tuo ruolo non consente questa operazione sul cliente.");
}
function assertRevision(actual: number, expected: number) {
  if (actual !== expected)
    fail(
      409,
      "Il cliente o i suoi permessi sono stati modificati. Chiudi e riapri il modulo per ricaricarli.",
    );
}
async function lock(db: pg.PoolClient, id?: string) {
  // Serialize with global capability edits and administrator revocations, then
  // read current privileges. No command can commit using privileges lost in wait.
  await db.query("SELECT pg_advisory_xact_lock(50481501)");
  await assertRequestSection(db);
  if (id)
    await db.query("SELECT id FROM forgia_client WHERE id = $1 FOR UPDATE", [
      id,
    ]);
}
async function uniqueName<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505" &&
      "constraint" in error &&
      error.constraint === "forgia_client_unique_name"
    )
      fail(409, "Esiste già un cliente con questo nome.");
    throw error;
  }
}

export function listClients(
  actorId: string,
  input: ClientListInput,
): Promise<ClientList> {
  const pageSize = input.pageSize ?? 20;
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const parameters = [
      actorId,
      input.state === "trash",
      [...clientCapabilityIds],
      input.q,
      input.name || "",
      input.description || "",
    ];
    const where = `actor.id = $1 AND (c.deleted_at IS NOT NULL) = $2 AND ${clientVisibleSql}
      AND strpos(lower(c.name || ' ' || c.description), lower($4)) > 0
      AND strpos(lower(c.name), lower($5)) > 0 AND strpos(lower(c.description), lower($6)) > 0`;
    const total = (
      await db.query<{ total: number }>(
        `SELECT count(*)::int AS total
      FROM (${selectSql} WHERE ${where}) visible_clients`,
        parameters,
      )
    ).rows[0]!.total;
    const globalAccess = await readGlobalAccess(actorId, db);
    const canViewProjects = globalAccess.some(
      (capability) =>
        capability.capabilityId === "projects.view" && capability.allowed,
    );
    const listSelect = selectSql.replace(
      ' FROM forgia_client c CROSS JOIN "user" actor',
      `, CASE WHEN $9::boolean THEN (SELECT count(*)::int FROM forgia_project p
        WHERE p.client_id = c.id
        AND forgia_project_can_read(p.id, actor.id)) ELSE NULL END AS "projectCount"
        FROM forgia_client c CROSS JOIN "user" actor`,
    );
    const items = (
      await db.query<ClientList["items"][number]>(
        `${listSelect} WHERE ${where}
      ORDER BY lower(c.name), c.id LIMIT $8 OFFSET $7`,
        [...parameters, (input.page - 1) * pageSize, pageSize, canViewProjects],
      )
    ).rows;
    const canCreate = globalAccess.some(
      (capability) =>
        capability.capabilityId === "clients.create" && capability.allowed,
    );
    return { items, total, page: input.page, pageSize, canCreate };
  });
}
export function getClient(actorId: string, id: string) {
  return transaction((db) => readClient(db, actorId, id));
}
export function createClient(actorId: string, input: ClientFields) {
  return uniqueName(() =>
    transaction(async (db) => {
      await lock(db);
      await assertGlobalCapability(db, actorId, "clients.create");
      const id = randomUUID();
      await db.query(
        "INSERT INTO forgia_client (id, name, description) VALUES ($1, $2, $3)",
        [id, input.name, input.description],
      );
      await audit(db, actorId, "client.created", id);
      return { id };
    }),
  );
}
export function updateClient(
  actorId: string,
  id: string,
  input: ClientUpdateInput,
) {
  return uniqueName(() =>
    transaction(async (db) => {
      await lock(db, id);
      const client = await readClient(db, actorId, id);
      assertCapability(client, "client.update");
      if (client.deletedAt)
        fail(409, "Ripristina il cliente prima di modificarne i dati.");
      assertRevision(client.revision, input.revision);
      await db.query(
        "UPDATE forgia_client SET name = $2, description = $3, revision = revision + 1, updated_at = now() WHERE id = $1",
        [id, input.name, input.description],
      );
      await audit(db, actorId, "client.updated", id);
      return { updated: true };
    }),
  );
}
export async function changeClientState(
  actorId: string,
  id: string,
  action: "delete" | "restore" | "purge",
  revision: number,
) {
  let purgedCompanyId: string | undefined;
  const result = await transaction(async (db) => {
    await lock(db, id);
    const client = await readClient(db, actorId, id);
    assertCapability(client, `client.${action}`);
    assertRevision(client.revision, revision);
    if ((action === "delete") === Boolean(client.deletedAt))
      fail(
        409,
        action === "delete"
          ? "Il cliente è già nel cestino."
          : "Il cliente deve essere nel cestino.",
      );
    if (
      action !== "restore" &&
      (
        await db.query(
          "SELECT 1 FROM forgia_project WHERE client_id = $1 LIMIT 1",
          [id],
        )
      ).rowCount
    )
      fail(
        409,
        "Il cliente ha ancora progetti associati, anche archiviati o nel cestino. Trasferiscili o rimuovili prima di eliminare il cliente.",
      );
    if (action === "purge") {
      purgedCompanyId = await currentOrganizationId(db);
      await db.query("DELETE FROM forgia_client WHERE id = $1", [id]);
    } else
      await db.query(
        `UPDATE forgia_client SET deleted_at = ${action === "delete" ? "now()" : "NULL"}, revision = revision + 1, updated_at = now() WHERE id = $1`,
        [id],
      );
    await audit(
      db,
      actorId,
      `client.${action === "delete" ? "trashed" : action === "restore" ? "restored" : "purged"}`,
      id,
    );
    return { updated: true };
  });
  if (purgedCompanyId) {
    await deleteEncryptedLogoFile(purgedCompanyId, "clients", id);
  }
  return result;
}
async function requireManager(db: pg.PoolClient, actorId: string, id: string) {
  const client = await readClient(db, actorId, id);
  assertCapability(client, "client.permissions.manage");
  return client;
}
export function getClientAccess(
  actorId: string,
  id: string,
): Promise<ClientAccess> {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await requireManager(db, actorId, id);
    const revision = (
      await db.query<{ revision: number }>(
        "SELECT access_revision AS revision FROM forgia_client WHERE id = $1",
        [id],
      )
    ).rows[0]!.revision;
    const people = (
      await db.query<ClientAccess["people"][number]>(
        `SELECT u.id, u.name, u.email, u."isAdmin", u."isInstallationAdmin",
      EXISTS(SELECT 1 FROM forgia_client_manager m WHERE m.client_id=$1 AND m.person_id=u.id) AS "isManager",'[]'::jsonb AS roles
      FROM "user" u WHERE u.id NOT LIKE 'preview:%' AND (u."isAdmin"
        OR EXISTS(SELECT 1 FROM forgia_client_manager m WHERE m.client_id=$1 AND m.person_id=u.id))
      ORDER BY lower(u.name), u.id`,
        [id],
      )
    ).rows;
    return { revision, people };
  });
}
export function lookupClientPerson(actorId: string, id: string, email: string) {
  return transaction(async (db) => {
    await requireManager(db, actorId, id);
    // No installation-wide people directory for delegated client managers.
    return {
      person:
        (
          await db.query<ClientPerson>(
            'SELECT id, name, email, "isAdmin" FROM "user" WHERE email = $1 AND id NOT LIKE \'preview:%\'',
            [email],
          )
        ).rows[0] ?? null,
    };
  });
}
export function searchClientPeople(actorId: string, id: string, q: string) {
  return transaction(async (db) => {
    await requireManager(db, actorId, id);
    return {
      items: (
        await db.query<ClientPerson>(
          'SELECT id, name, email, "isAdmin" FROM "user" WHERE id NOT LIKE \'preview:%\' AND position($1 in lower(email)) > 0 ORDER BY email LIMIT 20',
          [q],
        )
      ).rows,
    };
  });
}
export function updateClientAccess(
  actorId: string,
  id: string,
  personId: string,
  input: ClientAccessInput,
) {
  return transaction(async (db) => {
    await lock(db, id);
    await requireManager(db, actorId, id);
    const actor = (
      await db.query<{ isAdmin: boolean }>(
        'SELECT "isAdmin" FROM "user" WHERE id = $1',
        [actorId],
      )
    ).rows[0]!;
    if (!actor.isAdmin && actorId === personId)
      fail(
        403,
        "Puoi modificare soltanto i permessi delle altre persone su questo cliente.",
      );
    const target = (
      await db.query<ClientPerson>(
        'SELECT id, "isAdmin" FROM "user" WHERE id = $1 AND id NOT LIKE \'preview:%\'',
        [personId],
      )
    ).rows[0];
    if (!target) fail(404, "Persona non trovata.");
    if (target.isAdmin && !actor.isAdmin)
      fail(403, "Gli amministratori di ForgIA mantengono tutti i permessi.");
    const revision = (
      await db.query<{ revision: number }>(
        "SELECT access_revision AS revision FROM forgia_client WHERE id = $1",
        [id],
      )
    ).rows[0]!.revision;
    assertRevision(revision, input.revision);
    if (!input.isManager) fail(400, "Assegnazione non valida.");
    const changed = await db.query(
      "INSERT INTO forgia_client_manager(client_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [id, personId],
    );
    if (!changed.rowCount) fail(409, "La persona è già gestore del cliente.");
    await db.query(
      "INSERT INTO forgia_audit(actor_id,action,target_id,details) VALUES($1,'client.manager.granted',$2,$3)",
      [actorId, id, { personId }],
    );
    await db.query(
      "UPDATE forgia_client SET access_revision = access_revision + 1 WHERE id = $1",
      [id],
    );
    return { updated: true };
  });
}

export function removeClientAccess(
  actorId: string,
  id: string,
  personId: string,
  revisionInput: number,
) {
  return transaction(async (db) => {
    await lock(db, id);
    await requireManager(db, actorId, id);
    const actor = (
      await db.query<{ isAdmin: boolean }>(
        'SELECT "isAdmin" FROM "user" WHERE id=$1',
        [actorId],
      )
    ).rows[0]!;
    if (!actor.isAdmin && actorId === personId)
      fail(
        403,
        "Puoi modificare soltanto i permessi delle altre persone su questo cliente.",
      );
    const target = (
      await db.query<{ isAdmin: boolean }>(
        'SELECT "isAdmin" FROM "user" WHERE id=$1 AND id NOT LIKE \'preview:%\'',
        [personId],
      )
    ).rows[0];
    if (!target) fail(404, "Persona non trovata.");
    if (target.isAdmin && !actor.isAdmin)
      fail(403, "Gli amministratori di ForgIA mantengono tutti i permessi.");
    const revision = (
      await db.query<{ revision: number }>(
        "SELECT access_revision AS revision FROM forgia_client WHERE id=$1",
        [id],
      )
    ).rows[0]!.revision;
    if (revision !== revisionInput)
      fail(409, "Le autorizzazioni sono state modificate. Ricarica la pagina.");
    const removed = await db.query(
      "DELETE FROM forgia_client_manager WHERE client_id=$1 AND person_id=$2",
      [id, personId],
    );
    if (!removed.rowCount) fail(404, "Gestore del cliente non trovato.");
    await db.query(
      "INSERT INTO forgia_audit(actor_id,action,target_id,details) VALUES($1,'client.manager.revoked',$2,$3)",
      [actorId, id, { personId }],
    );
    await db.query(
      "UPDATE forgia_client SET access_revision=access_revision+1 WHERE id=$1",
      [id],
    );
    return { removed: true };
  });
}

export function writeClientPhoto(
  actorId: string,
  id: string,
  revision: number,
  content: Buffer | null,
) {
  return runWithLogoFile("clients", id, content, (writeLogo) =>
    transaction(async (db) => {
      await lock(db, id);
      const company = await currentOrganizationId(db);
      const client = await readClient(db, actorId, id);
      assertCapability(client, "client.update");
      assertRevision(client.revision, revision);
      if (client.deletedAt)
        fail(409, "Ripristina il cliente prima di modificarlo.");
      if (content) {
        await writeLogo(company);
        await db.query(
          "INSERT INTO forgia_client_photo(client_id,content,stored_on_disk) VALUES($1,NULL,true) ON CONFLICT(client_id) DO UPDATE SET content=NULL,stored_on_disk=true",
          [id],
        );
      } else {
        await writeLogo(company);
        await db.query("DELETE FROM forgia_client_photo WHERE client_id=$1", [
          id,
        ]);
      }
      await db.query(
        "UPDATE forgia_client SET revision=revision+1 WHERE id=$1",
        [id],
      );
      await audit(
        db,
        actorId,
        content ? "client.photo.updated" : "client.photo.removed",
        id,
      );
      return company;
    }),
  );
}
export function readClientPhoto(actorId: string, id: string) {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const companyId = await currentOrganizationId(db);
    await readClient(db, actorId, id);
    const row = (
      await db.query<{ storedOnDisk: boolean; content: Buffer | null }>(
        'SELECT stored_on_disk AS "storedOnDisk", content FROM forgia_client_photo WHERE client_id=$1',
        [id],
      )
    ).rows[0];
    const resolved = await resolveLogoContent(
      companyId,
      "clients",
      id,
      row,
      (error) => {
        recordDiagnostic({
          source: "server",
          kind: "handled",
          referenceId: id,
          event: "client-logo-decrypt-failed",
          category: "unavailable",
          summary: "Lettura o decifratura logo cliente non riuscita",
          operation: {
            area: "client",
            name: "client.photo.read",
            targetType: "client",
            targetId: id,
          },
          error,
        });
      },
    );
    if (!resolved) fail(404, "Immagine non disponibile.");
    return resolved;
  });
}
