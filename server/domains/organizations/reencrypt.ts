import type pg from "pg";
import { getConfig } from "../../lib/config";
import {
  getOrganizationDatabase,
  getRootDatabase,
  transaction,
} from "../../lib/database";
import { needsReencryption, reencryptBytes } from "../../lib/encryption";
import { decryptSmtp, encryptSmtp } from "../../lib/smtp";

const BATCH_LIMIT = 50;

// SQL predicate matching any bytea column NOT encrypted with FGK1 + the active keyId.
// Prevents LIMIT 50 starvation once the first 50 physical rows are already rotated.
function staleEnvelopeSql(column: string, paramIndex: number): string {
  return `(
    octet_length(${column}) < 34
    OR substring(${column} FROM 1 FOR 4) <> '\\x46474b31'::bytea
    OR get_byte(${column}, 4) NOT BETWEEN 1 AND 32
    OR octet_length(${column}) < 5 + get_byte(${column}, 4) + 28
    OR substring(${column} FROM 6 FOR get_byte(${column}, 4)) <> convert_to($${paramIndex}, 'UTF8')
  )`;
}

async function reencryptOrganizationDatabase(
  database: pg.Pool,
  companyId: string,
): Promise<number> {
  const activeKeyId = getConfig().encryption.activeKeyId;
  let updated = 0;
  await transaction(async (db) => {
    const smtpRows = (
      await db.query<{ password: Buffer; scope: string | null }>(
        `SELECT password_encrypted AS password, current_setting('forgia.organization_id', true) AS scope
         FROM forgia_smtp_settings
         WHERE id=1 AND password_encrypted IS NOT NULL
           AND ${staleEnvelopeSql("password_encrypted", 1)}
         FOR UPDATE SKIP LOCKED`,
        [activeKeyId],
      )
    ).rows;
    for (const row of smtpRows) {
      if (!needsReencryption(row.password)) continue;
      // Match exact AAD used by smtp.put.ts and getEffectiveSmtp() ("" on root/default org).
      const scope = row.scope || "";
      const next = encryptSmtp(decryptSmtp(row.password, scope), scope);
      await db.query(
        "UPDATE forgia_smtp_settings SET password_encrypted=$1 WHERE id=1",
        [next],
      );
      updated++;
    }

    const ticketingRows = (
      await db.query<{ systemId: string; personId: string; key: Buffer }>(
        `SELECT system_id::text AS "systemId", person_id AS "personId", key_encrypted AS key
         FROM forgia_ticketing_credential
         WHERE ${staleEnvelopeSql("key_encrypted", 2)}
         ORDER BY system_id, person_id
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [BATCH_LIMIT, activeKeyId],
      )
    ).rows;
    for (const row of ticketingRows) {
      const next = reencryptBytes(
        row.key,
        "ticketing-key",
        `${row.systemId}:${row.personId}`,
      );
      if (!next.changed) continue;
      await db.query(
        "UPDATE forgia_ticketing_credential SET key_encrypted=$3 WHERE system_id=$1 AND person_id=$2",
        [row.systemId, row.personId, next.payload],
      );
      updated++;
    }

    const aiRows = (
      await db.query<{ ownerId: string; provider: string; credential: Buffer }>(
        `SELECT owner_id AS "ownerId", provider, credential_encrypted AS credential
         FROM forgia_ai_connection
         WHERE ${staleEnvelopeSql("credential_encrypted", 2)}
         ORDER BY owner_id, provider
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [BATCH_LIMIT, activeKeyId],
      )
    ).rows;
    for (const row of aiRows) {
      const next = reencryptBytes(
        row.credential,
        "ai-credential",
        `${row.ownerId}:${row.provider}`,
      );
      if (!next.changed) continue;
      await db.query(
        "UPDATE forgia_ai_connection SET credential_encrypted=$3 WHERE owner_id=$1 AND provider=$2",
        [row.ownerId, row.provider, next.payload],
      );
      updated++;
    }

    const repoRows = (
      await db.query<{ id: string; url: Buffer; token: Buffer | null }>(
        `SELECT id::text, url_encrypted AS url, token_encrypted AS token
         FROM forgia_repository
         WHERE ${staleEnvelopeSql("url_encrypted", 2)}
            OR (token_encrypted IS NOT NULL AND ${staleEnvelopeSql("token_encrypted", 2)})
         ORDER BY id
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [BATCH_LIMIT, activeKeyId],
      )
    ).rows;
    for (const row of repoRows) {
      const scope = `${companyId}:${row.id}`;
      const nextUrl = reencryptBytes(row.url, "git-url", scope);
      const nextToken = row.token
        ? reencryptBytes(row.token, "git-token", scope)
        : null;
      if (!nextUrl.changed && !nextToken?.changed) continue;
      await db.query(
        "UPDATE forgia_repository SET url_encrypted=$2, token_encrypted=$3 WHERE id=$1",
        [row.id, nextUrl.payload, nextToken ? nextToken.payload : null],
      );
      updated++;
    }

    const projectKnowledgeRows = (
      await db.query<{ id: string; projectId: string; content: Buffer }>(
        `SELECT id::text, project_id::text AS "projectId", content_encrypted AS content
         FROM forgia_project_knowledge
         WHERE content_encrypted IS NOT NULL
           AND ${staleEnvelopeSql("content_encrypted", 2)}
         ORDER BY id
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [BATCH_LIMIT, activeKeyId],
      )
    ).rows;
    for (const row of projectKnowledgeRows) {
      const next = reencryptBytes(
        row.content,
        "knowledge-content",
        `${companyId}:${row.projectId}:${row.id}`,
      );
      if (!next.changed) continue;
      await db.query(
        "UPDATE forgia_project_knowledge SET content_encrypted=$2 WHERE id=$1",
        [row.id, next.payload],
      );
      updated++;
    }

    const orgKnowledgeRows = (
      await db.query<{ id: string; content: Buffer }>(
        `SELECT id::text, content_encrypted AS content
         FROM forgia_organization_knowledge
         WHERE content_encrypted IS NOT NULL
           AND ${staleEnvelopeSql("content_encrypted", 2)}
         ORDER BY id
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [BATCH_LIMIT, activeKeyId],
      )
    ).rows;
    for (const row of orgKnowledgeRows) {
      const next = reencryptBytes(
        row.content,
        "knowledge-content",
        `${companyId}:${row.id}`,
      );
      if (!next.changed) continue;
      await db.query(
        "UPDATE forgia_organization_knowledge SET content_encrypted=$2 WHERE id=$1",
        [row.id, next.payload],
      );
      updated++;
    }
  }, database);
  return updated;
}

export async function reencryptRotatedRecords(): Promise<number> {
  const root = getRootDatabase();
  const activeKeyId = getConfig().encryption.activeKeyId;
  let updated = 0;

  await transaction(async (db) => {
    const diagnostics = (
      await db.query<{
        id: string;
        organizationId: string | null;
        encrypted: Buffer;
      }>(
        `SELECT id::text, organization_id::text AS "organizationId", details_encrypted AS encrypted
         FROM public.forgia_diagnostic
         WHERE ${staleEnvelopeSql("details_encrypted", 2)}
         ORDER BY id
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [BATCH_LIMIT, activeKeyId],
      )
    ).rows;
    for (const row of diagnostics) {
      const next = reencryptBytes(
        row.encrypted,
        "diagnostic",
        row.organizationId || "installation",
      );
      if (!next.changed) continue;
      await db.query(
        "UPDATE public.forgia_diagnostic SET details_encrypted=$2 WHERE id=$1",
        [row.id, next.payload],
      );
      updated++;
    }
  }, root);

  const companies = (
    await root.query<{ id: string; schema_name: string }>(
      "SELECT id, schema_name FROM public.forgia_organization",
    )
  ).rows;
  if (!companies.length) {
    updated += await reencryptOrganizationDatabase(
      root,
      "00000000-0000-4000-8000-000000000001",
    );
    return updated;
  }
  for (const company of companies) {
    const db =
      company.schema_name === "organization_default"
        ? root
        : getOrganizationDatabase(company.id, company.schema_name);
    updated += await reencryptOrganizationDatabase(db, company.id);
  }
  return updated;
}
