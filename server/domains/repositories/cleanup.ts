import { lstat, opendir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  getRootDatabase,
  getOrganizationDatabase,
  transaction,
} from "../../lib/database";
import { getConfig } from "../../lib/config";
import { lockProjects } from "../projects/policy";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const temporary = /^\.(?:staging|backup)-[a-f0-9-]{36}$/;
const GRACE_MS = 24 * 60 * 60 * 1000;

export async function sweepProjectCheckouts(
  directory: string,
  live: ReadonlySet<string>,
  budget: number,
  now = Date.now(),
): Promise<number> {
  let removed = 0;
  let missingLiveCheckout = false;
  for (const id of live) {
    try {
      if (!(await lstat(join(directory, id))).isDirectory())
        missingLiveCheckout = true;
    } catch {
      missingLiveCheckout = true;
    }
  }
  for await (const entry of await opendir(directory)) {
    if (removed >= budget) break;
    if (!entry.isDirectory() || live.has(entry.name)) continue;
    if (!uuid.test(entry.name) && !temporary.test(entry.name)) continue;
    // A backup may be the only recoverable copy after a process crash.
    if (entry.name.startsWith(".backup-") && missingLiveCheckout) continue;
    const path = join(directory, entry.name);
    if (now - (await lstat(path)).mtimeMs < GRACE_MS) continue;
    await rm(path, { recursive: true, force: true });
    removed++;
  }
  return removed;
}
export async function cleanupRepositoryCheckouts(): Promise<void> {
  const root = getConfig().reposDir;
  try {
    await lstat(root);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
  const organizations = (
    await getRootDatabase().query<{ id: string; schema_name: string }>(
      "SELECT id,schema_name FROM public.forgia_organization",
    )
  ).rows;
  const schemas = new Map(
    organizations.map((row) => [row.id, row.schema_name]),
  );
  let budget = 100;
  for await (const org of await opendir(root)) {
    if (!org.isDirectory() || !uuid.test(org.name)) continue;
    for await (const project of await opendir(join(root, org.name))) {
      if (!project.isDirectory() || !uuid.test(project.name)) continue;
      const schema = schemas.get(org.name);
      const live = schema
        ? await transaction(
            async (db) => {
              await lockProjects(db);
              return new Set(
                (
                  await db.query<{ id: string }>(
                    "SELECT id FROM forgia_repository WHERE project_id=$1",
                    [project.name],
                  )
                ).rows.map((row) => row.id),
              );
            },
            getOrganizationDatabase(org.name, schema),
          )
        : new Set<string>();
      budget -= await sweepProjectCheckouts(
        join(root, org.name, project.name),
        live,
        budget,
      );
      await rmdir(join(root, org.name, project.name)).catch(() => undefined);
      if (budget <= 0) return;
    }
    await rmdir(join(root, org.name)).catch(() => undefined);
  }
}
