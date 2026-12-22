import { timing } from "./config";
import type pg from "pg";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Delivery } from "../../../shared/schemas/runner";
import {
  stepReceiptSchema,
  snapshotSchema,
  patchResultSchema,
} from "../../../shared/schemas/execution";
import { encryptValue, decryptValue } from "../../lib/encryption";
import type { ImplementationExecutor } from "../implementations/execution";
import { cloneReceiptSchema } from "../implementations/preparation-executor";
import { withJobLease, type JobLease } from "../implementations/lease";
import { ImplRuntimeError } from "../implementations/transport";

type Assignment = JobLease & {
  runner_id: string;
  attempts: number;
  signal: AbortSignal;
};

// The agent never receives a lease token. The control plane owns the
// checkpoint, and a response is useful only to this waiting attempt.
async function exchange<T>(
  pool: pg.Pool,
  job: Assignment,
  operation: Delivery["operation"],
  args: unknown[],
  schema: z.ZodType<T>,
  signal: AbortSignal,
) {
  const id = randomUUID();
  const aad = job.organization_id + ":" + id;
  const request = encryptValue(
    JSON.stringify({ operation, args }),
    "runner-request",
    aad,
  );
  await withJobLease(pool, job, async (db) => {
    await db.query(
      `INSERT INTO public.forgia_runner_exchange
 (id,runner_id,organization_id,job_id,attempt,provider,request_encrypted) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        id,
        job.runner_id,
        job.organization_id,
        job.id,
        job.attempts,
        job.access?.provider ?? null,
        request,
      ],
    );
  });
  try {
    for (;;) {
      await delay(100, undefined, { signal });
      const row = (
        await pool.query<{ response: Buffer | null; expired: boolean }>(
          `SELECT response_encrypted AS response,coalesce(renewed_at,created_at)<clock_timestamp()-make_interval(secs=>$2) AS expired
   FROM public.forgia_runner_exchange WHERE id=$1`,
          [id, timing.lease - timing.marginMs / 1000],
        )
      ).rows[0];
      if (row?.response) {
        const reply = JSON.parse(
          decryptValue(row.response, "runner-response", aad),
        );
        if (!reply.ok) throw new ImplRuntimeError("worker-failed");
        return schema.parse(reply.value);
      }
      if (!row || row.expired) throw new ImplRuntimeError("runtime-timeout");
    }
  } finally {
    await pool.query(
      "UPDATE public.forgia_runner_exchange SET request_encrypted=NULL,response_encrypted=NULL,finished_at=coalesce(finished_at,clock_timestamp()) WHERE id=$1",
      [id],
    );
  }
}

export function remoteExecution(
  pool: pg.Pool,
  job: Assignment,
): ImplementationExecutor {
  const rules = new Map<string, string[]>();
  const call = <T>(
    op: Delivery["operation"],
    args: unknown[],
    schema: z.ZodType<T>,
    signal = job.signal,
  ) => exchange(pool, job, op, args, schema, signal);
  const effect = async (
    op: Delivery["operation"],
    arg: unknown,
    signal = job.signal,
  ) => {
    await call(op, [arg], z.null(), signal);
  };
  return {
    runnerId: job.runner_id,
    // Checks under SQL locks read the projection recorded by the last
    // inspection. The adapter must also enforce the rules at materialization.
    rules: async (ref) => rules.get(ref.repositoryId) ?? [],
    preparation: {
      reserve: (ref, signal) => effect("reserve", ref, signal),
      clone: (req, signal) => call("clone", [req], cloneReceiptSchema, signal),
    },
    workspace: {
      async exists(ref) {
        const info = await call(
          "exists",
          [ref],
          z.strictObject({
            present: z.boolean(),
            rules: cloneReceiptSchema.shape.rules,
          }),
        );
        rules.set(ref.repositoryId, info.rules);
        return info.present;
      },
      snapshot: (...args) => call("snapshot", args, snapshotSchema),
      verify: async (...args) => {
        await call("verify", args, z.null());
      },
      check: (ref, base, tree, signal) =>
        call("check", [ref, base, tree], patchResultSchema, signal),
      discardVersion: (ref) => effect("discardVersion", ref),
    },
    stage: (request, signal) => effect("stage", request, signal),
    run: (request, signal) => call("run", [request], stepReceiptSchema, signal),
    collect: (request, signal) => effect("collect", request, signal),
    discard: (request) => effect("discard", request),
  };
}
