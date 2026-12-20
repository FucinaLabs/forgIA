// The executor resolves these IDs within its own trust boundary. No checkout
// path, Git endpoint, credentials, lease token or source files cross it.
export interface PreparationResource {
  organizationId: string;
  projectId: string;
  implementationId: string;
  resourceId: string;
}

interface CloneRequest extends PreparationResource {
  jobId: string;
  repositoryId: string;
  linkId: string;
  baseBranch: string;
  branchName: string;
}

export interface CloneReceipt {
  baseCommit: string;
  rules: string[];
  revision: number;
}

export interface PreparationExecutor {
  reserve(resource: PreparationResource, signal: AbortSignal): Promise<void>;
  clone(request: CloneRequest, signal: AbortSignal): Promise<CloneReceipt>;
  discard(resource: PreparationResource): Promise<void>;
}
