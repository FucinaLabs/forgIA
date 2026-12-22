import type { z } from "zod";
import {
  connectorFailure,
  connectorManifest,
  type ConnectorManifest,
  type Invocation,
  type Operation,
} from "../shared/schemas/connector.ts";

class Failure extends Error {
  constructor(code: z.infer<typeof connectorFailure>) {
    super(connectorFailure.parse(code));
  }
}
// The caller supplies an already authorized destination and operation from
// local policy. The peer can only narrow the allowed set.
export async function* invoke<I, O>(
  manifest: ConnectorManifest,
  allowed: ReadonlySet<string>,
  name: string,
  handler: Operation<I, O>,
  frames: AsyncIterable<unknown>,
  context: Invocation,
) {
  let signal = context.signal;
  try {
    const spec = connectorManifest
      .parse(manifest)
      .operations.find((o) => o.name === name);
    if (
      !spec ||
      !allowed.has(context.destination) ||
      (spec.retry === "reconcile" && !handler.reconcile)
    )
      throw new Failure("denied");
    const { timeoutMs, maxBytes } = spec.limits;
    const timeout = context.job
      ? Math.min(timeoutMs, context.job.expires - Date.now())
      : timeoutMs;
    if (timeout <= 0) throw new Failure("stale");
    signal = AbortSignal.any([context.signal, AbortSignal.timeout(timeout)]);
    let bytes = 0;
    function check(data: unknown) {
      signal.throwIfAborted();
      bytes += Buffer.byteLength(JSON.stringify(data));
      if (bytes > maxBytes) throw new Failure("limited");
    }
    async function* inputs() {
      let count = 0;
      for await (const frame of frames) {
        check(frame);
        if (++count > 1 && !["duplex", "upload"].includes(spec!.flow))
          throw new Failure("invalid");
        yield handler.input.parse(frame);
      }
      if (!count && spec!.flow !== "event") throw new Failure("invalid");
    }
    signal.throwIfAborted();
    let count = 0;
    for await (const frame of handler.execute(inputs(), {
      ...context,
      signal,
    })) {
      const sanitized = handler.output.parse(frame);
      check(sanitized);
      if (++count > 1 && ["unary", "upload"].includes(spec.flow))
        throw new Failure("invalid");
      yield sanitized;
    }
    signal.throwIfAborted();
    if (!count && spec.flow === "unary") throw new Failure("invalid");
  } catch (error) {
    if (error instanceof Failure) throw error;
    if (context.signal.aborted) throw new Failure("cancelled");
    if (signal.aborted) throw new Failure("timeout");
    // Discard provider and schema diagnostics, even if they look like codes.
    throw new Failure("unavailable");
  }
}
