import type pg from "pg";
import {
  knowledgeByteLength,
  MAX_KNOWLEDGE_DOCUMENTS,
  MAX_KNOWLEDGE_TOTAL_BYTES,
  type KnowledgeCategory,
  type ProjectKnowledgeItem,
  type ProjectKnowledgeList,
} from "../../../shared/schemas/knowledge";
import { transaction } from "../../lib/database";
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
  content: string;
  enabled: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

const knowledgeSelect = `SELECT id::text, project_id::text AS "projectId", title, category, content, enabled,
  created_by AS "createdBy", updated_by AS "updatedBy",
  created_at::text AS "createdAt", updated_at::text AS "updatedAt"
  FROM forgia_project_knowledge`;

function toItem(row: KnowledgeRow): ProjectKnowledgeItem {
  return {
    ...row,
    byteLength: knowledgeByteLength(row.content),
  };
}

export async function listProjectKnowledge(
  actorId: string,
  projectId: string,
): Promise<ProjectKnowledgeList> {
  return transaction(async (db) => {
    const project = await readProject(db, actorId, projectId);
    const rows = (
      await db.query<KnowledgeRow>(
        `${knowledgeSelect} WHERE project_id = $1 ORDER BY updated_at DESC, title ASC`,
        [projectId],
      )
    ).rows;
    const items = rows.map(toItem);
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
  const rows = (
    await db.query<{
      title: string;
      category: KnowledgeCategory;
      content: string;
    }>(
      `SELECT title, category, content
       FROM forgia_project_knowledge
       WHERE project_id = $1 AND enabled = true
       ORDER BY category ASC, title ASC
       LIMIT $2`,
      [projectId, MAX_KNOWLEDGE_DOCUMENTS],
    )
  ).rows;
  return rows;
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
    const project = await readProject(db, actorId, projectId);
    assertProjectCapability(project, "project.update");
    assertProjectEditable(project);

    const stats = (
      await db.query<{ count: string; bytes: string }>(
        `SELECT COUNT(*)::text AS count, COALESCE(SUM(octet_length(content)), 0)::text AS bytes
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
    const nextBytes = Number(stats.bytes) + knowledgeByteLength(input.content);
    if (nextBytes > MAX_KNOWLEDGE_TOTAL_BYTES) {
      fail(
        409,
        "Spazio knowledge del progetto esaurito (massimo 256 KiB complessivi).",
      );
    }

    try {
      const row = (
        await db.query<KnowledgeRow>(
          `INSERT INTO forgia_project_knowledge (project_id, title, category, content, enabled, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $6)
           RETURNING id::text, project_id::text AS "projectId", title, category, content, enabled,
             created_by AS "createdBy", updated_by AS "updatedBy",
             created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
          [
            projectId,
            input.title,
            input.category,
            input.content,
            input.enabled,
            actorId,
          ],
        )
      ).rows[0]!;
      await projectAudit(db, actorId, "project.knowledge.created", projectId, {
        knowledgeId: row.id,
      });
      return toItem(row);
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
): Promise<ProjectKnowledgeItem> {
  return transaction(async (db) => {
    await lockProjects(db);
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

    const nextTitle = input.title ?? existing.title;
    const nextCategory = input.category ?? existing.category;
    const nextContent = input.content ?? existing.content;
    const nextEnabled = input.enabled ?? existing.enabled;

    if (input.content !== undefined) {
      const otherBytes = Number(
        (
          await db.query<{ bytes: string }>(
            `SELECT COALESCE(SUM(octet_length(content)), 0)::text AS bytes
             FROM forgia_project_knowledge WHERE project_id = $1 AND id <> $2`,
            [projectId, knowledgeId],
          )
        ).rows[0]!.bytes,
      );
      if (
        otherBytes + knowledgeByteLength(nextContent) >
        MAX_KNOWLEDGE_TOTAL_BYTES
      ) {
        fail(
          409,
          "Spazio knowledge del progetto esaurito (massimo 256 KiB complessivi).",
        );
      }
    }

    try {
      const row = (
        await db.query<KnowledgeRow>(
          `UPDATE forgia_project_knowledge
           SET title = $3, category = $4, content = $5, enabled = $6, updated_by = $7, updated_at = now()
           WHERE id = $1 AND project_id = $2
           RETURNING id::text, project_id::text AS "projectId", title, category, content, enabled,
             created_by AS "createdBy", updated_by AS "updatedBy",
             created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
          [
            knowledgeId,
            projectId,
            nextTitle,
            nextCategory,
            nextContent,
            nextEnabled,
            actorId,
          ],
        )
      ).rows[0]!;
      await projectAudit(db, actorId, "project.knowledge.updated", projectId, {
        knowledgeId,
      });
      return toItem(row);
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
): Promise<{ deleted: true }> {
  return transaction(async (db) => {
    await lockProjects(db);
    const project = await readProject(db, actorId, projectId);
    assertProjectCapability(project, "project.update");
    assertProjectEditable(project);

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
