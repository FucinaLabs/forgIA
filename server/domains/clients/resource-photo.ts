import type pg from "pg";
import { transaction } from "../../lib/database";
import { runWithLogoFile } from "../../lib/file-storage";

const client = "forgia_client_photo";
const project = "forgia_project_photo";
type Kind = "clients" | "projects";
function source(kind: Kind) {
  return kind === "clients"
    ? { table: client, key: "client_id" }
    : { table: project, key: "project_id" };
}

// A reader pins the selected version until its bytes have been read.
// Updating or purging the row waits for any earlier reader to finish.
export async function lockedPhoto(
  db: Pick<pg.PoolClient, "query">,
  kind: Kind,
  id: string,
) {
  const { table, key } = source(kind);
  return (
    await db.query<{
      storedOnDisk: boolean;
      content: Buffer | null;
      fileId: string | null;
    }>(
      `SELECT stored_on_disk AS "storedOnDisk", content, file_id AS "fileId" FROM ${table} WHERE ${key}=$1 FOR SHARE`,
      [id],
    )
  ).rows[0];
}

export function saveResourcePhoto(
  kind: Kind,
  id: string,
  content: Buffer | null,
  persist: (
    save: (db: pg.PoolClient, company: string) => Promise<void>,
  ) => Promise<string>,
) {
  const { table, key } = source(kind);
  return runWithLogoFile(
    kind,
    id,
    content,
    (stage) =>
      persist(async (db, company) => {
        // The organization has a permanent singleton row even on the first upload.
        // Share it with writers and exclude the orphan sweep until COMMIT.
        const lock = await db.query(
          "SELECT id FROM forgia_organization_photo WHERE id=1 FOR SHARE",
        );
        if (!lock.rowCount) throw new Error("Missing organization photo row");
        const previous = await lockedPhoto(db, kind, id);
        const version = await stage(company, previous?.fileId);
        if (version)
          await db.query(
            `INSERT INTO ${table}(${key},content,stored_on_disk,file_id) VALUES($1,NULL,true,$2) ON CONFLICT(${key}) DO UPDATE SET content=NULL,stored_on_disk=true,file_id=EXCLUDED.file_id`,
            [id, version],
          );
        else await db.query(`DELETE FROM ${table} WHERE ${key}=$1`, [id]);
      }),
    (version) =>
      transaction(async (db) => {
        // A first INSERT is invisible to a concurrent SELECT, even FOR SHARE.
        // Wait for the uploading transaction before checking the pointer.
        const barrier = await db.query(
          "SELECT id FROM forgia_organization_photo WHERE id=1 FOR UPDATE",
        );
        return (
          !barrier.rowCount ||
          (await lockedPhoto(db, kind, id))?.fileId === version
        );
      }),
  );
}
