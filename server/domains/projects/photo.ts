import { transaction } from "../../lib/database";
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
    await readProject(db, actorId, id);
    const row = (
      await db.query<{ content: Buffer }>(
        "SELECT content FROM forgia_project_photo WHERE project_id=$1",
        [id],
      )
    ).rows[0];
    if (!row) fail(404, "Immagine non disponibile.");
    return row.content;
  });
}
export function writeProjectPhoto(
  actorId: string,
  id: string,
  revision: number,
  content: Buffer | null,
) {
  return transaction(async (db) => {
    await lockProjects(db);
    const project = await readProject(db, actorId, id);
    assertProjectCapability(project, "project.update");
    assertProjectEditable(project);
    assertProjectRevision(project.revision, revision);
    if (content)
      await db.query(
        "INSERT INTO forgia_project_photo(project_id,content) VALUES($1,$2) ON CONFLICT(project_id) DO UPDATE SET content=EXCLUDED.content",
        [id, content],
      );
    else
      await db.query("DELETE FROM forgia_project_photo WHERE project_id=$1", [
        id,
      ]);
    await bumpProject(db, id);
    await projectAudit(
      db,
      actorId,
      content ? "project.photo.updated" : "project.photo.removed",
      id,
    );
    return { ok: true };
  });
}
