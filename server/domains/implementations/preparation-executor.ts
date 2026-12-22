import { z } from "zod";
import { gitObjectId } from "../../../shared/schemas/implementations";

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

export const cloneReceiptSchema = z.strictObject({
  baseCommit: gitObjectId,
  rules: z.array(z.string().max(256)).max(410),
  revision: z.int().nonnegative(),
});
export type CloneReceipt = z.infer<typeof cloneReceiptSchema>;

export interface PreparationExecutor {
  reserve(resource: PreparationResource, signal: AbortSignal): Promise<void>;
  clone(request: CloneRequest, signal: AbortSignal): Promise<CloneReceipt>;
  // Post-lease retirement only for adapters with direct access to their own storage.
  discard?(resource: PreparationResource): Promise<void>;
}
