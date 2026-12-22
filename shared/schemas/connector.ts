import { z } from "zod";

export const connectorName = z.string().regex(/^[a-z][a-z0-9.-]{0,62}$/);
const delivery = z.enum(["unary", "download", "upload", "duplex", "event"]);
const limits = z.strictObject({
  timeoutMs: z.int().positive().max(3600000),
  maxBytes: z.int().positive(),
  perMinute: z.int().positive(),
  concurrency: z.int().positive(),
});
const operation = z
  .strictObject({
    name: connectorName,
    flow: delivery,
    effect: z.enum(["read", "write", "sensitive"]),
    retry: z.enum(["safe", "key", "reconcile", "manual"]),
    residency: z.enum(["customer", "metadata", "approved-content"]),
    limits,
  })
  .refine((op) => op.retry !== "safe" || op.effect === "read");
export const connectorManifest = z
  .strictObject({
    protocol: z.literal(1),
    kind: connectorName,
    version: z.int().positive(),
    subject: z.enum(["personal", "organization"]),
    authentication: z.enum([
      "api-key",
      "pat",
      "oauth",
      "device",
      "application",
      "client-certificate",
      "none",
      "external",
    ]),
    operations: z.array(operation).min(1).max(64),
  })
  .refine(
    (m) =>
      new Set(m.operations.map((op) => op.name)).size === m.operations.length,
  );
export const connectorFailure = z.enum([
  "denied",
  "stale",
  "offline",
  "incompatible",
  "invalid",
  "limited",
  "timeout",
  "cancelled",
  "uncertain",
  "unavailable",
]);
export type ConnectorManifest = z.infer<typeof connectorManifest>;
export type Invocation = {
  organization: string;
  domain: string;
  actor: string;
  destination: string;
  connection: string;
  revision: number;
  requestId: string;
  job?: { id: string; attempt: number; expires: number };
  signal: AbortSignal;
};
// Only trusted local code registers a connector. Schemas describe its boundary,
// never executable instructions or a URL supplied by an assignment.
export interface Connector<C, S> {
  manifest: ConnectorManifest;
  config: z.ZodType<C>;
  credential: z.ZodType<S>;
  verify: (config: C, credential: S, signal: AbortSignal) => Promise<boolean>;
}
export type Operation<I, O> = {
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  execute: (input: AsyncIterable<I>, context: Invocation) => AsyncIterable<O>;
  reconcile?: (
    context: Invocation,
  ) => Promise<"applied" | "absent" | "uncertain">;
};
