import type pg from "pg";
import { z } from "zod";
import {
  knowledgeByteLength,
  MAX_KNOWLEDGE_DOCUMENTS,
  MAX_KNOWLEDGE_TOTAL_BYTES,
  type KnowledgeCategory,
  type OrganizationKnowledgeItem,
  type OrganizationKnowledgeList,
} from "../../../shared/schemas/knowledge";
import { transaction } from "../../lib/database";
import { audit, fail } from "../../lib/security";
import { lockProjects } from "../projects/policy";

interface KnowledgeRow {
  id: string;
  title: string;
  category: KnowledgeCategory;
  content: string;
  enabled: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

const knowledgeSelect = `SELECT id::text, title, category, content, enabled,
  created_by AS "createdBy", updated_by AS "updatedBy",
  created_at::text AS "createdAt", updated_at::text AS "updatedAt"
  FROM forgia_organization_knowledge`;

const notFoundMessage = "Documento knowledge dell’organizzazione non trovato.";

export function parseOrganizationKnowledgeId(raw: string | undefined): string {
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) fail(404, notFoundMessage);
  return parsed.data;
}

function throwIfDuplicateTitle(error: unknown): never {
  if ((error as { code?: string })?.code === "23505")
    fail(409, "Esiste già un documento con questo titolo nell’organizzazione.");
  throw error;
}

function summarize(
  items: OrganizationKnowledgeItem[],
  canManage: boolean,
): OrganizationKnowledgeList {
  let enabledCount = 0;
  let totalBytes = 0;
  for (const item of items) {
    if (item.enabled) enabledCount += 1;
    totalBytes += item.byteLength;
  }
  return {
    items,
    enabledCount,
    totalBytes,
    maxDocuments: MAX_KNOWLEDGE_DOCUMENTS,
    maxTotalBytes: MAX_KNOWLEDGE_TOTAL_BYTES,
    canManage,
  };
}

function toItem(row: KnowledgeRow): OrganizationKnowledgeItem {
  return {
    ...row,
    byteLength: knowledgeByteLength(row.content),
  };
}

async function assertOrganizationAdmin(db: pg.PoolClient, actorId: string) {
  const row = (
    await db.query<{ isAdmin: boolean }>(
      'SELECT "isAdmin" FROM "user" WHERE id = $1',
      [actorId],
    )
  ).rows[0];
  if (!row?.isAdmin)
    fail(
      403,
      "Questa operazione richiede un amministratore dell’organizzazione.",
    );
}

async function readStats(db: pg.PoolClient, excludeId?: string) {
  return (
    await db.query<{ count: string; bytes: string }>(
      `SELECT COUNT(*)::text AS count, COALESCE(SUM(octet_length(content)), 0)::text AS bytes
       FROM forgia_organization_knowledge
       WHERE ($1::uuid IS NULL OR id <> $1)`,
      [excludeId ?? null],
    )
  ).rows[0]!;
}

export async function listOrganizationKnowledge(
  actorId: string,
): Promise<OrganizationKnowledgeList> {
  return transaction(async (db) => {
    const actor = (
      await db.query<{ isAdmin: boolean }>(
        'SELECT "isAdmin" FROM "user" WHERE id = $1',
        [actorId],
      )
    ).rows[0];
    if (!actor) fail(403, "Non hai accesso a questa organizzazione.");
    const items = (
      await db.query<KnowledgeRow>(
        actor.isAdmin
          ? `${knowledgeSelect} ORDER BY updated_at DESC, title ASC`
          : `${knowledgeSelect} WHERE enabled = true ORDER BY updated_at DESC, title ASC`,
      )
    ).rows.map((row) =>
      actor.isAdmin
        ? toItem(row)
        : toItem({ ...row, createdBy: "", updatedBy: "" }),
    );
    return summarize(items, actor.isAdmin);
  });
}

export async function listEnabledOrganizationKnowledge(
  db: pg.PoolClient,
): Promise<{ title: string; category: KnowledgeCategory; content: string }[]> {
  return (
    await db.query<{
      title: string;
      category: KnowledgeCategory;
      content: string;
    }>(
      `SELECT title, category, content
       FROM forgia_organization_knowledge
       WHERE enabled = true
       ORDER BY category ASC, title ASC
       LIMIT $1`,
      [MAX_KNOWLEDGE_DOCUMENTS],
    )
  ).rows;
}

export async function createOrganizationKnowledge(
  actorId: string,
  input: {
    title: string;
    category: KnowledgeCategory;
    content: string;
    enabled: boolean;
  },
): Promise<OrganizationKnowledgeItem> {
  return transaction(async (db) => {
    await lockProjects(db);
    await assertOrganizationAdmin(db, actorId);
    const stats = await readStats(db);
    if (Number(stats.count) >= MAX_KNOWLEDGE_DOCUMENTS) {
      fail(
        409,
        `Limite raggiunto: massimo ${MAX_KNOWLEDGE_DOCUMENTS} documenti di knowledge per organizzazione.`,
      );
    }
    if (
      Number(stats.bytes) + knowledgeByteLength(input.content) >
      MAX_KNOWLEDGE_TOTAL_BYTES
    ) {
      fail(
        409,
        "Spazio knowledge dell’organizzazione esaurito (massimo 256 KiB complessivi).",
      );
    }

    try {
      const row = (
        await db.query<KnowledgeRow>(
          `INSERT INTO forgia_organization_knowledge (title, category, content, enabled, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $5)
           RETURNING id::text, title, category, content, enabled,
             created_by AS "createdBy", updated_by AS "updatedBy",
             created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
          [input.title, input.category, input.content, input.enabled, actorId],
        )
      ).rows[0]!;
      await audit(db, actorId, "organization.knowledge.created", row.id);
      return toItem(row);
    } catch (error) {
      throwIfDuplicateTitle(error);
    }
  });
}

export async function updateOrganizationKnowledge(
  actorId: string,
  knowledgeId: string,
  input: {
    title?: string;
    category?: KnowledgeCategory;
    content?: string;
    enabled?: boolean;
  },
): Promise<OrganizationKnowledgeItem> {
  return transaction(async (db) => {
    await lockProjects(db);
    await assertOrganizationAdmin(db, actorId);
    const existing = (
      await db.query<KnowledgeRow>(`${knowledgeSelect} WHERE id = $1`, [
        knowledgeId,
      ])
    ).rows[0];
    if (!existing) fail(404, notFoundMessage);

    const next = {
      title: input.title ?? existing.title,
      category: input.category ?? existing.category,
      content: input.content ?? existing.content,
      enabled: input.enabled ?? existing.enabled,
    };
    if (input.content !== undefined) {
      const stats = await readStats(db, knowledgeId);
      if (
        Number(stats.bytes) + knowledgeByteLength(next.content) >
        MAX_KNOWLEDGE_TOTAL_BYTES
      ) {
        fail(
          409,
          "Spazio knowledge dell’organizzazione esaurito (massimo 256 KiB complessivi).",
        );
      }
    }

    try {
      const row = (
        await db.query<KnowledgeRow>(
          `UPDATE forgia_organization_knowledge
           SET title = $2, category = $3, content = $4, enabled = $5, updated_by = $6, updated_at = now()
           WHERE id = $1
           RETURNING id::text, title, category, content, enabled,
             created_by AS "createdBy", updated_by AS "updatedBy",
             created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
          [
            knowledgeId,
            next.title,
            next.category,
            next.content,
            next.enabled,
            actorId,
          ],
        )
      ).rows[0]!;
      await audit(db, actorId, "organization.knowledge.updated", knowledgeId);
      return toItem(row);
    } catch (error) {
      throwIfDuplicateTitle(error);
    }
  });
}

export async function deleteOrganizationKnowledge(
  actorId: string,
  knowledgeId: string,
): Promise<{ deleted: true }> {
  return transaction(async (db) => {
    await lockProjects(db);
    await assertOrganizationAdmin(db, actorId);
    const result = await db.query(
      "DELETE FROM forgia_organization_knowledge WHERE id = $1",
      [knowledgeId],
    );
    if (!result.rowCount) fail(404, notFoundMessage);
    await audit(db, actorId, "organization.knowledge.deleted", knowledgeId);
    return { deleted: true };
  });
}
