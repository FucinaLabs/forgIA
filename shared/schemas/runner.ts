import { z } from "zod";
import { workspaceRefSchema, stepIntentSchema } from "./execution.ts";
import {
  gitObjectId,
  implementationDiffStatsSchema,
} from "./implementations.ts";

export const protocolVersion = 1;
export const runnerCapacity = z.strictObject({
  implementation: z.int().min(0).max(1024),
  interview: z.int().min(0).max(1024),
});
const key = z.string().min(80).max(512);
const nonce = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const exchangeId = z.uuid();
export const progressSchema = z.strictObject({
  type: z.enum(["stage", "text", "thinking", "tool"]),
  stage: z.string().max(120).optional(),
  role: z.string().max(64).optional(),
  delta: z.string().max(16384).optional(),
  tool: z.string().max(256).optional(),
});
export const nodeCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("enroll"), token: nonce, publicKey: key }),
  z.strictObject({ action: z.literal("rotate"), publicKey: key }),
  z.strictObject({ action: z.literal("activate") }),
  z.strictObject({
    action: z.literal("heartbeat"),
    available: z.boolean(),
    capacity: runnerCapacity,
  }),
  z.strictObject({
    action: z.literal("pull"),
    waitMs: z.int().min(0).max(25000),
    free: runnerCapacity,
    active: z.array(z.uuid()).max(2048),
  }),
  z.strictObject({ action: z.literal("accept"), exchangeId }),
  z.strictObject({ action: z.literal("renew"), exchangeId }),
  z.strictObject({
    action: z.literal("event"),
    exchangeId,
    position: z.int().min(1).max(4096),
    event: progressSchema,
  }),
  z.strictObject({
    action: z.literal("complete"),
    exchangeId,
    position: z.int().min(0).max(4096),
    result: z.discriminatedUnion("ok", [
      z.strictObject({ ok: z.literal(true), value: z.json() }),
      z.strictObject({ ok: z.literal(false) }),
    ]),
  }),
]);
export type NodeCommand = z.infer<typeof nodeCommand>;
const runnerId = z.uuid();
export const runnerAdminCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({
    action: z.literal("invite"),
    name: z.string().trim().min(1).max(100),
    installation: z.boolean().default(false),
  }),
  z.strictObject({
    action: z.literal("authorize"),
    runnerId,
    enabled: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("drain"),
    runnerId,
    draining: z.boolean(),
  }),
  z.strictObject({ action: z.literal("revoke"), runnerId }),
]);

export const leaseWindow = z.strictObject({
  remainingMs: z.int().nonnegative(),
  renewMs: z.int().positive(),
  marginMs: z.int().positive(),
});
const resource = workspaceRefSchema
  .omit({ generation: true, repositoryId: true })
  .extend({ resourceId: z.uuid() });
const clone = resource.extend({
  jobId: z.uuid(),
  linkId: z.uuid(),
  repositoryId: z.uuid(),
  baseBranch: z.string().min(1).max(1024),
  branchName: z.string().min(1).max(1024),
});
const review = z.strictObject({
  baseCommit: gitObjectId,
  stats: implementationDiffStatsSchema,
  diffText: z.string().max(2097152),
});
const step = z.tuple([stepIntentSchema]);
const workspace = z.tuple([workspaceRefSchema]);
const operations = {
  reserve: z.tuple([resource]),
  clone: z.tuple([clone]),
  exists: workspace,
  snapshot: z.tuple([
    workspaceRefSchema,
    gitObjectId,
    z.array(z.string().max(256)).max(2048),
  ]),
  verify: z.tuple([workspaceRefSchema, review]),
  check: z.tuple([workspaceRefSchema, gitObjectId, gitObjectId]),
  discardVersion: workspace,
  stage: step,
  run: step,
  collect: step,
  discard: step,
};
export const deliverySchema = leaseWindow
  .extend({
    exchangeId,
    jobId: z.uuid(),
    runnerId,
    organizationId: z.guid(),
    projectId: z.uuid(),
    implementationId: z.uuid(),
    attempt: z.int().positive(),
    kind: z.enum(["implementation", "interview"]),
    operation: z.enum(
      Object.keys(operations) as Array<keyof typeof operations>,
    ),
    args: z.array(z.json()).max(4),
    cursor: z.int().nonnegative(),
  })
  .refine((value) => {
    const result = operations[value.operation].safeParse(value.args);
    if (!result.success || value.kind !== "implementation") return false;
    const [first] = result.data;
    const scope = "assignment" in first ? first.assignment : first;
    return (
      scope.organizationId === value.organizationId &&
      scope.projectId === value.projectId &&
      scope.implementationId === value.implementationId &&
      (!("jobId" in scope) || scope.jobId === value.jobId) &&
      (!("runnerId" in scope) ||
        (scope.runnerId === value.runnerId && scope.attempt === value.attempt))
    );
  });
export type Delivery = z.infer<typeof deliverySchema>;
