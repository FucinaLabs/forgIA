import { randomUUID } from "node:crypto";
import type pg from "pg";
import {
  knowledgeByteLength,
  MAX_KNOWLEDGE_DOCUMENTS,
  MAX_KNOWLEDGE_TOTAL_BYTES,
  type KnowledgeCategory,
  type ProjectKnowledgeItem,
  type ProjectKnowledgeList,
} from "../../../shared/schemas/knowledge";
import { currentOrganizationId, transaction } from "../../lib/database";
import {
  decryptKnowledgeContent,
  encryptKnowledgeContent,
} from "../../lib/encryption";
import { fail } from "../../lib/security";
import {
  assertProjectCapability,
  assertProjectEditable,
  lockProjects,
  projectAudit,
  readProject,
} from "./policy";

interface KnowledgeRow {
  id: string;
  projectId: string;
  title: string;
  category: KnowledgeCategory;
  content: string | null;
  contentEncrypted: Buffer | null;
  byteLength: number;
  enabled: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

const knowledgeSelect = `SELECT id::text, project_id::text AS "projectId", title, category, content,
  content_encrypted AS "contentEncrypted", byte_length AS "byteLength", enabled,
  created_by AS "createdBy", updated_by AS "updatedBy",
  created_at::text AS "createdAt", updated_at::text AS "updatedAt"
  FROM forgia_project_knowledge`;

function projectKnowledgeAad(companyId: string, projectId: string, id: string) {
  return `${companyId}:${projectId}:${id}`;
}

function decryptProjectKnowledge(companyId: string, row: KnowledgeRow): string {
  return decryptKnowledgeContent(
    projectKnowledgeAad(companyId, row.projectId, row.id),
    row,
  );
}

function toItem(companyId: string, row: KnowledgeRow): ProjectKnowledgeItem {
  const { contentEncrypted: _, ...rest } = row;
  const content = decryptProjectKnowledge(companyId, row);
  return {
    ...rest,
    content,
    byteLength: row.byteLength || knowledgeByteLength(content),
  };
}

export async function listProjectKnowledge(
  actorId: string,
  projectId: string,
): Promise<ProjectKnowledgeList> {
  return transaction(async (db) => {
    const companyId = await currentOrganizationId(db);
    const project = await readProject(db, actorId, projectId);
    const rows = (
      await db.query<KnowledgeRow>(
        `${knowledgeSelect} WHERE project_id = $1 ORDER BY updated_at DESC, title ASC`,
        [projectId],
      )
    ).rows;
    const items = rows.map((row) => toItem(companyId, row));
    return {
      items,
      enabledCount: items.filter((item) => item.enabled).length,
      totalBytes: items.reduce((sum, item) => sum + item.byteLength, 0),
      maxDocuments: MAX_KNOWLEDGE_DOCUMENTS,
      maxTotalBytes: MAX_KNOWLEDGE_TOTAL_BYTES,
      canManage:
        project.state === "active" &&
        project.capabilities.includes("project.update"),
    };
  });
}

export async function listEnabledProjectKnowledge(
  db: pg.PoolClient,
  projectId: string,
): Promise<{ title: string; category: KnowledgeCategory; content: string }[]> {
  const companyId = await currentOrganizationId(db);
  const rows = (
    await db.query<{
      id: string;
      title: string;
      category: KnowledgeCategory;
      content: string | null;
      contentEncrypted: Buffer | null;
    }>(
      `SELECT id::text, title, category, content, content_encrypted AS "contentEncrypted"
       FROM forgia_project_knowledge
       WHERE project_id = $1 AND enabled = true
       ORDER BY category ASC, title ASC
       LIMIT $2`,
      [projectId, MAX_KNOWLEDGE_DOCUMENTS],
    )
  ).rows;
  return rows.map((row) => ({
    title: row.title,
    category: row.category,
    content: decryptKnowledgeContent(
      projectKnowledgeAad(companyId, projectId, row.id),
      row,
    ),
  }));
}

export async function createProjectKnowledge(
  actorId: string,
  projectId: string,
  input: {
    title: string;
    category: KnowledgeCategory;
    content: string;
    enabled: boolean;
  },
): Promise<ProjectKnowledgeItem> {
  return transaction(async (db) => {
    await lockProjects(db);
    const companyId = await currentOrganizationId(db);
    const project = await readProject(db, actorId, projectId);
    assertProjectCapability(project, "project.update");
    assertProjectEditable(project);

    const stats = (
      await db.query<{ count: string; bytes: string }>(
        `SELECT COUNT(*)::text AS count, COALESCE(SUM(CASE WHEN byte_length > 0 THEN byte_length ELSE COALESCE(octet_length(content), 0) END), 0)::text AS bytes
         FROM forgia_project_knowledge WHERE project_id = $1`,
        [projectId],
      )
    ).rows[0]!;
    if (Number(stats.count) >= MAX_KNOWLEDGE_DOCUMENTS) {
      fail(
        409,
        `Limite raggiunto: massimo ${MAX_KNOWLEDGE_DOCUMENTS} documenti di knowledge per progetto.`,
      );
    }
    const byteLength = knowledgeByteLength(input.content);
    const nextBytes = Number(stats.bytes) + byteLength;
    if (nextBytes > MAX_KNOWLEDGE_TOTAL_BYTES) {
      fail(
        409,
        "Spazio knowledge del progetto esaurito (massimo 256 KiB complessivi).",
      );
    }

    const id = randomUUID();
    const contentEncrypted = encryptKnowledgeContent(
      projectKnowledgeAad(companyId, projectId, id),
      input.content,
    );
    try {
      const row = (
        await db.query<KnowledgeRow>(
          `INSERT INTO forgia_project_knowledge (id, project_id, title, category, content, content_encrypted, byte_length, enabled, created_by, updated_by)
           VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8, $8)
           RETURNING id::text, project_id::text AS "projectId", title, category, content,
             content_encrypted AS "contentEncrypted", byte_length AS "byteLength", enabled,
             created_by AS "createdBy", updated_by AS "updatedBy",
             created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
          [
            id,
            projectId,
            input.title,
            input.category,
            contentEncrypted,
            byteLength,
            input.enabled,
            actorId,
          ],
        )
      ).rows[0]!;
      await projectAudit(db, actorId, "project.knowledge.created", projectId, {
        knowledgeId: row.id,
      });
      return toItem(companyId, row);
    } catch (error) {
      if ((error as { code?: string })?.code === "23505") {
        fail(409, "Esiste già un documento con questo titolo nel progetto.");
      }
      throw error;
    }
  });
}

export async function updateProjectKnowledge(
  actorId: string,
  projectId: string,
  knowledgeId: string,
  input: {
    title?: string;
    category?: KnowledgeCategory;
    content?: string;
    enabled?: boolean;
  },
  expectedVersion?: string,
): Promise<ProjectKnowledgeItem> {
  return transaction(async (db) => {
    await lockProjects(db);
    const companyId = await currentOrganizationId(db);
    const project = await readProject(db, actorId, projectId);
    assertProjectCapability(project, "project.update");
    assertProjectEditable(project);

    const existing = (
      await db.query<KnowledgeRow>(
        `${knowledgeSelect} WHERE id = $1 AND project_id = $2`,
        [knowledgeId, projectId],
      )
    ).rows[0];
    if (!existing) fail(404, "Documento knowledge non trovato.");
    if (expectedVersion !== undefined && existing.updatedAt !== expectedVersion)
      fail(409, "I dati sono stati modificati. Aggiorna la pagina e riprova.");

    const nextTitle = input.title ?? existing.title;
    const nextCategory = input.category ?? existing.category;
    const nextContent =
      input.content ?? decryptProjectKnowledge(companyId, existing);
    const nextByteLength = knowledgeByteLength(nextContent);
    const nextEnabled = input.enabled ?? existing.enabled;

    if (input.content !== undefined) {
      const otherBytes = Number(
        (
          await db.query<{ bytes: string }>(
            `SELECT COALESCE(SUM(CASE WHEN byte_length > 0 THEN byte_length ELSE COALESCE(octet_length(content), 0) END), 0)::text AS bytes
             FROM forgia_project_knowledge WHERE project_id = $1 AND id <> $2`,
            [projectId, knowledgeId],
          )
        ).rows[0]!.bytes,
      );
      if (otherBytes + nextByteLength > MAX_KNOWLEDGE_TOTAL_BYTES) {
        fail(
          409,
          "Spazio knowledge del progetto esaurito (massimo 256 KiB complessivi).",
        );
      }
    }

    const contentEncrypted = encryptKnowledgeContent(
      projectKnowledgeAad(companyId, projectId, knowledgeId),
      nextContent,
    );
    try {
      const row = (
        await db.query<KnowledgeRow>(
          `UPDATE forgia_project_knowledge
           SET title = $3, category = $4, content = NULL, content_encrypted = $5, byte_length = $6, enabled = $7, updated_by = $8, updated_at = greatest(clock_timestamp(), updated_at + interval '1 microsecond')
           WHERE id = $1 AND project_id = $2
           RETURNING id::text, project_id::text AS "projectId", title, category, content,
             content_encrypted AS "contentEncrypted", byte_length AS "byteLength", enabled,
             created_by AS "createdBy", updated_by AS "updatedBy",
             created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
          [
            knowledgeId,
            projectId,
            nextTitle,
            nextCategory,
            contentEncrypted,
            nextByteLength,
            nextEnabled,
            actorId,
          ],
        )
      ).rows[0]!;
      await projectAudit(db, actorId, "project.knowledge.updated", projectId, {
        knowledgeId,
      });
      return toItem(companyId, row);
    } catch (error) {
      if ((error as { code?: string })?.code === "23505") {
        fail(409, "Esiste già un documento con questo titolo nel progetto.");
      }
      throw error;
    }
  });
}

export async function deleteProjectKnowledge(
  actorId: string,
  projectId: string,
  knowledgeId: string,
  expectedVersion?: string,
): Promise<{ deleted: true }> {
  return transaction(async (db) => {
    await lockProjects(db);
    const project = await readProject(db, actorId, projectId);
    assertProjectCapability(project, "project.update");
    assertProjectEditable(project);

    if (expectedVersion !== undefined) {
      const current = (
        await db.query<{ version: string }>(
          "SELECT updated_at::text AS version FROM forgia_project_knowledge WHERE id = $1 AND project_id = $2",
          [knowledgeId, projectId],
        )
      ).rows[0];
      if (current && current.version !== expectedVersion)
        fail(
          409,
          "I dati sono stati modificati. Aggiorna la pagina e riprova.",
        );
    }
    const result = await db.query(
      `DELETE FROM forgia_project_knowledge WHERE id = $1 AND project_id = $2`,
      [knowledgeId, projectId],
    );
    if (!result.rowCount) fail(404, "Documento knowledge non trovato.");

    await projectAudit(db, actorId, "project.knowledge.deleted", projectId, {
      knowledgeId,
    });
    return { deleted: true };
  });
}
