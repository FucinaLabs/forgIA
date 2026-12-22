import { AccessRevoked } from "./execution-access";
import { LeaseInterrupted, renewLease, type JobLease } from "./lease";

import { timing } from "../runners/config";
const heartbeatMs = timing.renewMs;
const graceMs = Math.min(10000, timing.marginMs);

// Never overlap renewals. A stalled pool checkout or a broken connection
// stops dispatch even when the database cannot confirm a cancellation.
export function watchLease(job: JobLease, deadline: Date) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout>;
  const deadlineTimer = setTimeout(
    () => controller.abort(new LeaseInterrupted("runtime-timeout")),
    Math.max(0, deadline.getTime() - Date.now()),
  );
  deadlineTimer.unref();
  const unavailable = () =>
    controller.abort(new LeaseInterrupted("database-unavailable"));
  const beat = async () => {
    if (signal.aborted) return;
    timer = setTimeout(unavailable, graceMs);
    timer.unref();
    try {
      await renewLease(job, signal);
    } catch (error) {
      if (error instanceof LeaseInterrupted || error instanceof AccessRevoked)
        controller.abort(error);
      else unavailable();
    } finally {
      clearTimeout(timer);
      if (!signal.aborted) schedule();
    }
  };
  function schedule() {
    timer = setTimeout(() => {
      void beat();
    }, heartbeatMs);
    timer.unref();
  }
  schedule();
  return {
    signal,
    stop() {
      clearTimeout(timer);
      clearTimeout(deadlineTimer);
      controller.abort();
    },
  };
}
