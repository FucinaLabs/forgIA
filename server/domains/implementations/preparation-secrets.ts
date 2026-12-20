import { randomUUID } from "node:crypto";
import type { ImplementationCreate } from "../../../shared/schemas/implementations";

// A restart (including reuse of a hostname and PID) must lose affinity.
export const localSchedulerId = randomUUID();
type Tokens = NonNullable<ImplementationCreate["gitTokens"]>;
const pending = new Map<string, { tokens: Tokens; timer: NodeJS.Timeout }>();

export function forgetGitTokens(jobId: string) {
  const entry = pending.get(jobId);
  if (entry) clearTimeout(entry.timer);
  pending.delete(jobId);
}

// Install before COMMIT so a scheduler cannot see the job first. Expiry
// bounds retention even after an uncertain commit or a remote cancellation.
export function retainGitTokens(jobId: string, tokens?: Tokens) {
  if (!tokens?.length) return;
  const timer = setTimeout(() => forgetGitTokens(jobId), 30 * 60_000);
  timer.unref();
  pending.set(jobId, { tokens, timer });
}

export function temporaryGitToken(jobId: string, repositoryId: string) {
  return pending
    .get(jobId)
    ?.tokens.find((t) => t.repositoryId === repositoryId);
}
