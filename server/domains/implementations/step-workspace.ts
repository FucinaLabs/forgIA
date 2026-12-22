import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  open,
  opendir,
  rm,
  type FileHandle,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { getSchedulerDatabase } from "../../lib/database";
import { getConfig } from "../../lib/config";
import { assertUuid } from "../../lib/file-storage";
import { implementationWorkspacePath } from "../repositories/git-workspace";
import { composeRunnerId } from "./placement";
import { ImplRuntimeError } from "./transport";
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

// One budget across all repositories. Import also walks the previous private
// version to restore excluded paths. Bound traversal even for skipped entries.
class CopyBudget {
  private bytes: number;
  private entries: number;
  private visits: number;
  private readonly depth: number;
  readonly buffer?: Buffer;

  constructor(phase: "stage" | "import") {
    const cfg = getConfig().implementation;
    this.bytes = cfg.maxCopyMb * 1024 * 1024;
    this.entries = cfg.maxCopyEntries;
    this.visits = this.entries * (phase === "import" ? 2 : 1);
    this.depth = cfg.maxCopyDepth;
    if (phase === "import") this.buffer = Buffer.alloc(512 * 1024);
  }

  visit(depth: number) {
    if (--this.visits < 0) throw new ImplRuntimeError("workspace-entries");
    if (depth > this.depth) throw new ImplRuntimeError("workspace-depth");
  }

  addEntries(count = 1) {
    this.entries -= count;
    if (this.entries < 0) throw new ImplRuntimeError("workspace-entries");
  }

  addBytes(size: number) {
    if (size > this.bytes) throw new ImplRuntimeError("workspace-bytes");
    this.bytes -= size;
  }
}

// An open descriptor left by a worker could still grow while we are reading.
// Never issue a copy of unbounded length from a worker-controlled inode.
async function copyBoundedFile(
  file: FileHandle,
  dest: string,
  size: number,
  buffer: Buffer,
  signal: AbortSignal,
) {
  const target = await open(dest, "wx", 0o600);
  try {
    let remaining = size;
    while (remaining > 0) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(
        buffer,
        0,
        Math.min(remaining, buffer.length),
        null,
      );
      if (!bytesRead) throw Error("workspace-file-changed");
      await target.writeFile(buffer.subarray(0, bytesRead));
      remaining -= bytesRead;
    }
    if ((await file.stat()).size !== size)
      throw Error("workspace-file-changed");
  } finally {
    await target.close();
  }
}

async function copyRegularFile(
  src: string,
  dest: string,
  budget: CopyBudget,
  signal: AbortSignal,
) {
  const file = await open(
    src,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw Error("workspace-file-unsupported");
    budget.addBytes(stat.size);
    if (budget.buffer) {
      await copyBoundedFile(file, dest, stat.size, budget.buffer, signal);
    } else {
      await copyFile(
        "/proc/self/fd/" + file.fd,
        dest,
        constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
      );
    }
    await chmod(dest, stat.mode & 0o100 ? 0o770 : 0o660);
  } finally {
    await file.close();
  }
}

async function restoreParents(target: string, budget: CopyBudget) {
  // A worker can remove a visible parent of a protected file. Count every
  // directory we need to recreate, starting with mkdir's first new path.
  const created = await mkdir(target, { recursive: true, mode: 0o700 });
  if (created)
    budget.addEntries(target.slice(created.length).split("/").length);
}

// The caller owns the destination directory. Pin the source directory on
// Linux before opening each child. A subsequent rename cannot redirect a copy to
// the web container's secrets. Never share an inode with an accepted version.
async function copyDirectory(
  source: string,
  target: string,
  signal: AbortSignal,
  budget: CopyBudget,
  view?: View,
  relative = "",
  depth = 1,
) {
  signal.throwIfAborted();
  const handle = await open(
    source,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY,
  );
  try {
    const pinned = "/proc/self/fd/" + handle.fd;
    if (!view?.restore) await chmod(target, 0o2770);
    for await (const entry of await opendir(pinned)) {
      signal.throwIfAborted();
      budget.visit(depth);
      if (entry.name === ".git" || entry.isSymbolicLink()) continue;
      const src = join(pinned, entry.name);
      const dest = join(target, entry.name);
      const path = join(relative, entry.name);
      const excluded = view?.excluded(path, entry.isDirectory());
      // The second pass reads only from the previous private generation.
      // Re-create missing parents, but fail if an ancestor became a file.
      if (view?.restore && !excluded) {
        if (entry.isDirectory())
          await copyDirectory(src, dest, signal, budget, view, path, depth + 1);
        continue;
      }
      if (view?.restore) await restoreParents(target, budget);
      else if (excluded) continue;
      budget.addEntries();
      if (entry.isDirectory()) {
        await mkdir(dest, { mode: 0o770 });
        await copyDirectory(
          src,
          dest,
          signal,
          budget,
          view?.restore ? undefined : view,
          path,
          depth + 1,
        );
        continue;
      }
      if (!entry.isFile()) throw Error("workspace-file-unsupported");
      await copyRegularFile(src, dest, budget, signal);
    }
  } finally {
    await handle.close();
  }
}

type StepLocation = { organization_id: string; project_id: string };
type WorkLocation = StepLocation & { implementation_id: string };
type Version = Pick<
  StoredImplementationRepoRow,
  "repository_id" | "workspace_generation" | "workspace_resource"
>;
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

function workspaceCopyError(error: unknown) {
  if (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOSPC" || error.code === "EDQUOT")
  )
    return new ImplRuntimeError("workspace-full", 507);
  return error;
}

export async function stageStep(
  job: WorkLocation,
  stepId: string,
  repos: Version[],
  repositories: Repositories,
  signal: AbortSignal,
) {
  const root = stepDirectory(job, stepId);
  const budget = new CopyBudget("stage");
  let created = false;
  try {
    await mkdir(dirname(root), { recursive: true, mode: 0o711 });
    // Only the trusted supervisor can open the gate to the assigned step GID.
    await mkdir(root, { mode: 0o700 });
    created = true;
    for (const repo of repos) {
      if (!repo.repository_id) throw Error("workspace-missing");
      const source = implementationWorkspacePath(
        job.organization_id,
        job.project_id,
        job.implementation_id,
        repo.repository_id,
        repo.workspace_generation,
        repo.workspace_resource,
      );
      const target = join(root, repo.repository_id);
      await mkdir(target, { mode: 0o770 });
      await copyDirectory(
        source,
        target,
        signal,
        budget,
        visibleFiles(repositories, repo.repository_id),
      );
    }
  } catch (error) {
    if (created) await discardStep(job, stepId);
    throw workspaceCopyError(error);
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
  await getSchedulerDatabase().query(
    "DELETE FROM public.forgia_implementation_step_cleanup WHERE step_id=$1 AND organization_id=$2 AND project_id=$3",
    [stepId, job.organization_id, job.project_id],
  );
}

// Reclaim only a retired step. A crash can leave a private directory even
// when the job has already been deleted. Never scan or infer paths from disk.
export async function cleanupRetiredSteps() {
  const tasks = await getSchedulerDatabase().query<
    StepLocation & { step_id: string }
  >(
    `
  WITH due AS (
    SELECT s.step_id FROM public.forgia_implementation_step_cleanup s
    WHERE (s.runner_id IS NULL OR s.runner_id=$1) AND EXISTS(SELECT 1 FROM public.forgia_serving_organization o WHERE o.id=s.organization_id) AND s.next_attempt_at<=now() AND NOT EXISTS (
      SELECT 1 FROM public.forgia_implementation_job j WHERE j.id=s.job_id
      AND j.state='running' AND j.attempts=s.attempt)
    ORDER BY s.next_attempt_at LIMIT 32 FOR UPDATE OF s SKIP LOCKED
  )
  UPDATE public.forgia_implementation_step_cleanup s SET next_attempt_at=now()+interval '10 minutes'
  FROM due WHERE due.step_id=s.step_id RETURNING s.step_id,s.organization_id,s.project_id`,
    [composeRunnerId],
  );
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
  job: WorkLocation,
  stepId: string,
  repos: Version[],
  repositories: Repositories,
  signal: AbortSignal,
) {
  const root = stepDirectory(job, stepId);
  const budget = new CopyBudget("import");
  const versioned: Version[] = [];
  try {
    await chmod(root, 0o700);
    for (const repo of repos) {
      if (!repo.repository_id) throw Error("workspace-missing");
      const dir = implementationWorkspacePath(
        job.organization_id,
        job.project_id,
        job.implementation_id,
        repo.repository_id,
        stepId,
        repo.workspace_resource,
      );
      await mkdir(dirname(dir), { recursive: true, mode: 0o700 });
      const previous = implementationWorkspacePath(
        job.organization_id,
        job.project_id,
        job.implementation_id,
        repo.repository_id,
        repo.workspace_generation,
        repo.workspace_resource,
      );
      const view = visibleFiles(repositories, repo.repository_id);
      // Only a successful exclusive mkdir grants cleanup ownership. A
      // duplicate import must never remove another attempt's generation.
      await mkdir(dir, { mode: 0o770 });
      versioned.push({ ...repo, workspace_generation: stepId });
      await copyDirectory(
        join(root, repo.repository_id),
        dir,
        signal,
        budget,
        view,
      );
      await copyDirectory(previous, dir, signal, budget, {
        ...view,
        restore: true,
      });
    }
  } catch (error) {
    await discardVersions(job, versioned);
    throw workspaceCopyError(error);
  }
  return versioned;
}

export async function discardVersions(job: WorkLocation, repos: Version[]) {
  for (const repo of repos) {
    if (!repo.workspace_generation || !repo.repository_id) continue;
    const dir = implementationWorkspacePath(
      job.organization_id,
      job.project_id,
      job.implementation_id,
      repo.repository_id,
      repo.workspace_generation,
      repo.workspace_resource,
    );
    await rm(dir, { recursive: true, force: true });
  }
}
