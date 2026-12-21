import { saveResourcePhoto, lockedPhoto } from "../clients/resource-photo";
import type { ProjectFields } from "../../../shared/types/projects";
import { updateProjectFields } from "./commands";
import { currentOrganizationId, transaction } from "../../lib/database";
import { recordDiagnostic } from "../audit/diagnostics";
import { resolveLogoContent } from "../../lib/file-storage";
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
    const companyId = await currentOrganizationId(db);
    const row = await lockedPhoto(db, "projects", id);
    await readProject(db, actorId, id);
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
  return saveResourcePhoto("projects", id, content, (writeLogo) =>
    transaction(async (db) => {
      await lockProjects(db);
      const company = await currentOrganizationId(db);
      const project = await readProject(db, actorId, id);
      assertProjectCapability(project, "project.update");
      assertProjectEditable(project);
      assertProjectRevision(project.revision, revision);
      if (fields) await updateProjectFields(db, actorId, id, fields);
      await writeLogo(db, company);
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
