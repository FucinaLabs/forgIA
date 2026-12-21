import type { ProjectFields } from "../../../shared/types/projects";
import { updateProjectFields } from "./commands";
import { currentOrganizationId, transaction } from "../../lib/database";
import { recordDiagnostic } from "../audit/diagnostics";
import { resolveLogoContent, runWithLogoFile } from "../../lib/file-storage";
import { fail } from "../../lib/security";
import {
  readProject,
  lockProjects,
  assertProjectCapability,
  assertProjectEditable,
  assertProjectRevision,
  bumpProject,
  projectAudit,
} from "./policy";
export function readProjectPhoto(actorId: string, id: string) {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const companyId = await currentOrganizationId(db);
    await readProject(db, actorId, id);
    const row = (
      await db.query<{ storedOnDisk: boolean; content: Buffer | null }>(
        'SELECT stored_on_disk AS "storedOnDisk", content FROM forgia_project_photo WHERE project_id=$1',
        [id],
      )
    ).rows[0];
    const resolved = await resolveLogoContent(
      companyId,
      "projects",
      id,
      row,
      (error) => {
        recordDiagnostic({
          source: "server",
          kind: "handled",
          referenceId: id,
          event: "project-logo-decrypt-failed",
          category: "unavailable",
          summary: "Lettura o decifratura logo progetto non riuscita",
          operation: {
            area: "project",
            name: "project.photo.read",
            targetType: "project",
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
export function writeProjectPhoto(
  actorId: string,
  id: string,
  revision: number,
  content: Buffer | null,
  fields?: ProjectFields,
) {
  return runWithLogoFile("projects", id, content, (writeLogo) =>
    transaction(async (db) => {
      await lockProjects(db);
      const company = await currentOrganizationId(db);
      const project = await readProject(db, actorId, id);
      assertProjectCapability(project, "project.update");
      assertProjectEditable(project);
      assertProjectRevision(project.revision, revision);
      if (fields) await updateProjectFields(db, actorId, id, fields);
      if (content) {
        await writeLogo(company);
        await db.query(
          "INSERT INTO forgia_project_photo(project_id,content,stored_on_disk) VALUES($1,NULL,true) ON CONFLICT(project_id) DO UPDATE SET content=NULL,stored_on_disk=true",
          [id],
        );
      } else {
        await writeLogo(company);
        await db.query("DELETE FROM forgia_project_photo WHERE project_id=$1", [
          id,
        ]);
      }
      await bumpProject(db, id);
      await projectAudit(
        db,
        actorId,
        content ? "project.photo.updated" : "project.photo.removed",
        id,
      );
      return company;
    }),
  );
}
