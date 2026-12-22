import type pg from "pg";
import {
  interviewExclusionPolicySchema,
  type InterviewExclusionPolicy,
} from "../../../shared/schemas/ai-exclusions";
import { captureExclusionPolicy } from "../repositories/exclusions";
import type {
  ExecutionScope,
  WorkspaceRef,
} from "../../../shared/schemas/execution";
import { localMaintenance } from "./local-workspace";
import { workspaceRef } from "./execution";

type ReadRules = (ref: WorkspaceRef) => Promise<string[]>;
type Source = {
  id: string;
  resource?: string | null;
  generation: string | null;
};

// The synchronized checkout and the clone may be at different commits.
// A more restrictive rule in either one wins.
async function currentRules(
  db: pg.PoolClient,
  location: ExecutionScope,
  sources: Source[],
  rules: ReadRules,
) {
  const current = await captureExclusionPolicy(
    db,
    location.projectId,
    sources.map((s) => s.id),
  );
  if (current.repositories.length !== sources.length)
    throw Error("implementation-repository-unavailable");
  for (const repo of current.repositories) {
    const source = sources.find((s) => s.id === repo.id)!;
    const ref = workspaceRef(location, {
      repository_id: repo.id,
      workspace_generation: source.generation,
      workspace_resource: source.resource ?? null,
    });
    repo.rules = [...new Set([...repo.rules, ...(await rules(ref))])];
  }
  return current;
}

export async function captureImplementationPolicy(
  db: pg.PoolClient,
  projectId: string,
  initial: InterviewExclusionPolicy,
  cloneRules: Map<string, string[]>,
) {
  const current = await captureExclusionPolicy(
    db,
    projectId,
    initial.repositories.map((repo) => repo.id),
  );
  if (current.repositories.length !== initial.repositories.length)
    throw Error("implementation-repository-unavailable");
  for (const repo of current.repositories) {
    const before = initial.repositories.find((item) => item.id === repo.id);
    const cloned = cloneRules.get(repo.id);
    if (!before || !cloned)
      throw Error("implementation-repository-unavailable");
    repo.rules = [...new Set([...before.rules, ...repo.rules, ...cloned])];
  }
  return interviewExclusionPolicySchema.parse(current);
}

// A stricter rule invalidates the run. Updating the matcher in place cannot
// revoke content already present in prior messages, plans and diff artifacts.
export async function implementationPolicyCurrent(
  db: pg.PoolClient,
  location: ExecutionScope,
  rules: ReadRules = localMaintenance.rules,
) {
  const scoped = (
    await db.query<{ links: Source[]; policy: InterviewExclusionPolicy }>(
      `
 SELECT i.ai_exclusion_policy AS policy,
        json_agg(json_build_object('id',r.repository_id,'generation',r.workspace_generation,'resource',r.workspace_resource)) AS links
 FROM forgia_implementation_repo r JOIN forgia_implementation i ON i.id=r.implementation_id
 WHERE i.id=$1 AND i.project_id=$2 AND r.push_state<>'pushed'
 GROUP BY i.id`,
      [location.implementationId, location.projectId],
    )
  ).rows[0];
  if (!scoped?.policy || scoped.links.some((link) => !link.id)) return false;
  const { policy, links } = scoped;
  const current = await currentRules(db, location, links, rules);
  return current.repositories.every((repo) => {
    const saved = policy.repositories.find((item) => item.id === repo.id);
    return !!saved && repo.rules.every((rule) => saved.rules.includes(rule));
  });
}
