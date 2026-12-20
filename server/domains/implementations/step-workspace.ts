import { constants } from "node:fs";
import { chmod, copyFile, mkdir, open, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getRootDatabase } from "../../lib/database";
import { getConfig } from "../../lib/config";
import { assertUuid } from "../../lib/file-storage";
import { implementationWorkspacePath } from "../repositories/git-workspace";
import type { JobLease } from "./lease";
import type { StoredImplementationRepoRow } from "./store";

import { createAiExclusionMatcher } from "../../../shared/ai-exclusions";
import {
  AI_EXCLUSION_FILE,
  DEFAULT_AI_EXCLUSIONS,
} from "../../../shared/schemas/ai-exclusions";
import type { ImplStepInput } from "../../../shared/schemas/implementations";

type Repositories = ImplStepInput["repositories"];
type View = {
  excluded: ReturnType<typeof createAiExclusionMatcher>;
  restore: boolean;
};
function visibleFiles(repositories: Repositories, id: string): View {
  const repository = repositories.find((item) => item.id === id);
  if (!repository) throw Error("workspace-missing");
  return {
    excluded: createAiExclusionMatcher([
      ...new Set([
        ...DEFAULT_AI_EXCLUSIONS,
        "/" + AI_EXCLUSION_FILE,
        ...repository.rules,
      ]),
    ]),
    restore: false,
  };
}

async function copyRegularFile(src: string, dest: string) {
  const file = await open(
    src,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw Error("workspace-file-unsupported");
    await copyFile(
      "/proc/self/fd/" + file.fd,
      dest,
      constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
    );
    await chmod(dest, stat.mode & 0o100 ? 0o770 : 0o660);
  } finally {
    await file.close();
  }
}

// The source may have untrusted writers. Open each path component relative to
// a pinned directory on Linux. A subsequent rename cannot redirect a copy to
// the web container's secrets. Never share an inode with an accepted version.
async function copyDirectory(
  source: string,
  target: string,
  signal: AbortSignal,
  view?: View,
  relative = "",
) {
  signal.throwIfAborted();
  const handle = await open(
    source,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY,
  );
  try {
    const pinned = "/proc/self/fd/" + handle.fd;
    if (!view?.restore) {
      await mkdir(target, { mode: 0o770 });
      await chmod(target, 0o2770);
    }
    for (const entry of await readdir(pinned, { withFileTypes: true })) {
      signal.throwIfAborted();
      if (entry.name === ".git" || entry.isSymbolicLink()) continue;
      const src = join(pinned, entry.name);
      const dest = join(target, entry.name);
      const path = join(relative, entry.name);
      const excluded = view?.excluded(path, entry.isDirectory());
      // The second pass reads only from the previous private generation.
      // Re-create missing parents, but fail if an ancestor became a file.
      if (view?.restore) {
        if (!excluded) {
          if (entry.isDirectory())
            await copyDirectory(src, dest, signal, view, path);
          continue;
        }
        await mkdir(target, { recursive: true, mode: 0o700 });
      } else if (excluded) continue;
      if (entry.isDirectory()) {
        await copyDirectory(
          src,
          dest,
          signal,
          view?.restore ? undefined : view,
          path,
        );
        continue;
      }
      if (!entry.isFile()) throw Error("workspace-file-unsupported");
      await copyRegularFile(src, dest);
    }
  } finally {
    await handle.close();
  }
}

type StepLocation = Pick<JobLease, "organization_id" | "project_id">;
function stepDirectory(job: StepLocation, stepId: string) {
  assertUuid(job.organization_id, "organization");
  assertUuid(job.project_id, "project");
  assertUuid(stepId, "step");
  return join(
    getConfig().implementation.stepsDir,
    job.organization_id,
    job.project_id,
    stepId,
  );
}

export async function stageStep(
  job: JobLease,
  stepId: string,
  repos: StoredImplementationRepoRow[],
  repositories: Repositories,
  signal: AbortSignal,
) {
  const root = stepDirectory(job, stepId);
  await mkdir(dirname(root), { recursive: true, mode: 0o711 });
  // Only the trusted supervisor can open the gate to the assigned step GID.
  await mkdir(root, { mode: 0o700 });
  try {
    for (const repo of repos) {
      if (!repo.repository_id) throw Error("workspace-missing");
      const source = implementationWorkspacePath(
        job.organization_id,
        job.project_id,
        job.implementation_id,
        repo.repository_id,
        repo.workspace_generation,
      );
      await copyDirectory(
        source,
        join(root, repo.repository_id),
        signal,
        visibleFiles(repositories, repo.repository_id),
      );
    }
  } catch (error) {
    await discardStep(job, stepId);
    throw error;
  }
}

export async function discardStep(job: StepLocation, stepId: string) {
  const root = stepDirectory(job, stepId);
  try {
    await chmod(root, 0o700);
    await rm(root, { recursive: true, force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await getRootDatabase().query(
    "DELETE FROM public.forgia_implementation_step_cleanup WHERE step_id=$1 AND organization_id=$2 AND project_id=$3",
    [stepId, job.organization_id, job.project_id],
  );
}

// Reclaim only a retired step. A crash can leave a private directory even
// when the job has already been deleted. Never scan or infer paths from disk.
export async function cleanupRetiredSteps() {
  const tasks = await getRootDatabase().query<
    StepLocation & { step_id: string }
  >(`
  WITH due AS (
    SELECT s.step_id FROM public.forgia_implementation_step_cleanup s
    WHERE s.next_attempt_at<=now() AND NOT EXISTS (
      SELECT 1 FROM public.forgia_implementation_job j WHERE j.id=s.job_id
      AND j.state='running' AND j.attempts=s.attempt)
    ORDER BY s.next_attempt_at LIMIT 32 FOR UPDATE OF s SKIP LOCKED
  )
  UPDATE public.forgia_implementation_step_cleanup s SET next_attempt_at=now()+interval '10 minutes'
  FROM due WHERE due.step_id=s.step_id RETURNING s.step_id,s.organization_id,s.project_id`);
  let failure: unknown;
  for (const task of tasks.rows) {
    try {
      await discardStep(task, task.step_id);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

// Only the web container mounts the destination. The database selects the
// generation together with the accepted coder checkpoint, never by rename.
export async function copyStepResult(
  job: JobLease,
  stepId: string,
  repos: StoredImplementationRepoRow[],
  repositories: Repositories,
  signal: AbortSignal,
) {
  const root = stepDirectory(job, stepId);
  await chmod(root, 0o700);
  const versioned = repos.map((repo) => ({
    ...repo,
    workspace_generation: stepId,
  }));
  try {
    for (const repo of repos) {
      if (!repo.repository_id) throw Error("workspace-missing");
      const dir = implementationWorkspacePath(
        job.organization_id,
        job.project_id,
        job.implementation_id,
        repo.repository_id,
        stepId,
      );
      await mkdir(dirname(dir), { recursive: true, mode: 0o700 });
      const previous = implementationWorkspacePath(
        job.organization_id,
        job.project_id,
        job.implementation_id,
        repo.repository_id,
        repo.workspace_generation,
      );
      const view = visibleFiles(repositories, repo.repository_id);
      await copyDirectory(join(root, repo.repository_id), dir, signal, view);
      await copyDirectory(previous, dir, signal, { ...view, restore: true });
    }
  } catch (error) {
    await discardVersions(job, versioned);
    throw error;
  }
  return versioned;
}

export async function discardVersions(
  job: JobLease,
  repos: StoredImplementationRepoRow[],
) {
  for (const repo of repos) {
    if (!repo.workspace_generation || !repo.repository_id) continue;
    const dir = implementationWorkspacePath(
      job.organization_id,
      job.project_id,
      job.implementation_id,
      repo.repository_id,
      repo.workspace_generation,
    );
    await rm(dir, { recursive: true, force: true });
  }
}
