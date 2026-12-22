import { implementationErrorMessage } from "../../../shared/schemas/implementations";
import { fail } from "../../lib/security";
import type {
  ExecutionScope,
  WorkspaceRef,
} from "../../../shared/schemas/execution";
import type {
  CommitExecutor,
  PublicationExecutor,
  WorkspaceExecutor,
} from "./execution";
import { GitFailure } from "../repositories/diagnostics";
import { exclusionFileRules } from "../repositories/exclusions";
import {
  implementationWorkspacePath,
  workspaceExists,
  checkGitPatch,
  readWorkspaceDiff,
  verifiedWorkspaceTree,
  commitWorkspaceChanges,
  pushWorkspaceBranch,
  verifyRemoteBranch,
  removeImplementationWorkspace,
  switchWorkspaceBranch,
} from "../repositories/git-workspace";
import { discardVersions } from "./step-workspace";
import { releaseImplRuntimeSession } from "./transport";
import { composeRunnerId } from "./placement";

function directory(ref: WorkspaceRef) {
  return implementationWorkspacePath(
    ref.organizationId,
    ref.projectId,
    ref.implementationId,
    ref.repositoryId,
    ref.generation,
    ref.resourceId,
  );
}
function exists(ref: WorkspaceRef) {
  return workspaceExists(directory(ref));
}
export const localWorkspace: WorkspaceExecutor = {
  exists,
  snapshot: (ref, base, rules) =>
    readWorkspaceDiff(directory(ref), base, rules),
  async verify(ref, review) {
    await verifiedWorkspaceTree(directory(ref), review);
  },
  async check(ref, base, tree, signal) {
    try {
      const exitCode = await checkGitPatch(directory(ref), base, tree, signal);
      signal?.throwIfAborted();
      if (exitCode === 0) return { status: "passed", exitCode };
      if (exitCode === 2) return { status: "failed", exitCode };
      return { status: "unavailable", exitCode };
    } catch (error) {
      if (signal?.aborted) return { status: "cancelled", exitCode: null };
      if (error instanceof GitFailure && error.reason === "timeout")
        return { status: "timeout", exitCode: null };
      return { status: "unavailable", exitCode: null };
    }
  },
  discardVersion: (ref) =>
    discardVersions(
      {
        organization_id: ref.organizationId,
        project_id: ref.projectId,
        implementation_id: ref.implementationId,
      },
      [
        {
          repository_id: ref.repositoryId,
          workspace_resource: ref.resourceId,
          workspace_generation: ref.generation,
        },
      ],
    ),
};

export const localCommit: CommitExecutor = {
  exists,
  commit: (ref, branch, message, review) =>
    commitWorkspaceChanges(directory(ref), branch, message, review),
};

export function localPublisher({
  url,
  username,
  token,
}: {
  url: string;
  username: string;
  token: string;
}): PublicationExecutor {
  return {
    publish: ({ workspace, branchName, commitSha }, authorize) =>
      pushWorkspaceBranch({
        implementationId: workspace.implementationId,
        repositoryId: workspace.repositoryId,
        workspaceDir: directory(workspace),
        url,
        username,
        token,
        branchName,
        commitSha,
        authorize,
      }),
    resolve: (branchName) =>
      verifyRemoteBranch({ url, username, token, branchName }),
  };
}

export const localMaintenance = {
  runnerId: composeRunnerId,
  rules: (ref: WorkspaceRef) => exclusionFileRules(directory(ref)),
  rename: (ref: WorkspaceRef, branch: string) =>
    switchWorkspaceBranch(directory(ref), branch),
  remove: (scope: ExecutionScope) =>
    removeImplementationWorkspace(
      scope.organizationId,
      scope.projectId,
      scope.implementationId,
    ),
  release: (scope: ExecutionScope) =>
    releaseImplRuntimeSession(scope.implementationId),
};

export function requireLocalWorkspace(row: {
  workspace_runner_id?: string | null;
}) {
  if (row.workspace_runner_id && row.workspace_runner_id !== composeRunnerId)
    fail(409, implementationErrorMessage("workspace-missing"));
}
