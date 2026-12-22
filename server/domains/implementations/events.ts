export interface ImplementationLiveEvent {
  type:
    | "stage"
    | "text"
    | "thinking"
    | "tool"
    | "checkpoint"
    | "state"
    | "done"
    | "error";
  stage?: string;
  role?: string;
  delta?: string;
  tool?: string;
  state?: string;
  phase?: string;
  cycle?: number;
  summary?: string;
  code?: string;
}

type Listener = (event: ImplementationLiveEvent) => void;
const listeners = new Map<string, Set<Listener>>();

export function subscribeImplementationEvents(
  organizationId: string,
  implementationId: string,
  listener: Listener,
): () => void {
  const key = organizationId + ":" + implementationId;
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) listeners.delete(key);
  };
}

export function emitImplementationEvent(
  organizationId: string,
  implementationId: string,
  event: ImplementationLiveEvent,
): void {
  const set = listeners.get(organizationId + ":" + implementationId);
  if (!set) return;
  for (const listener of set) {
    try {
      listener(event);
    } catch {
      /* Ignore closed listener errors. */
    }
  }
}

const IMPLEMENTATION_TERMINAL_STATES = new Set([
  "pushed",
  "cancelled",
  "ready_for_review",
  "failed",
  "paused",
  "uncertain",
]);

function isTerminalImplementationEvent(ev: {
  type?: string;
  state?: string;
}): boolean {
  return (
    ev.type === "done" ||
    ev.type === "error" ||
    (ev.type === "state" &&
      typeof ev.state === "string" &&
      IMPLEMENTATION_TERMINAL_STATES.has(ev.state))
  );
}

interface StreamOptions {
  organizationId: string;
  implementationId: string;
  readSnapshot: () => Promise<{
    state: string;
    current_phase: string;
    cycle_count: number;
  }>;
  authorize: () => Promise<boolean | ImplementationLiveEvent>;
  onBeforeStream?: () => void;
  replay?: () => Promise<{ payload: unknown; cursor: string }[]>;
  send: (payload: unknown, cursor?: string) => void;
  end: () => void;
  onClose?: (close: () => void) => () => void;
  keepAlive?: () => void;
}

// Subscribe before the first read. Keep one bounded queue and one in-flight
// access check. Events arriving during a check need their own authorization.
export async function streamImplementationEvents(params: StreamOptions) {
  const closed = Promise.withResolvers<void>();
  let active = false,
    stopped = false,
    overflow = false;
  let bytes = 0;
  let events: ImplementationLiveEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unbind: (() => void) | undefined;
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    unsubscribe();
    unbind?.();
    events = [];
    closed.resolve();
    params.end();
  }
  function schedule() {
    if (stopped) return;
    active = true;
    timer = setTimeout(
      () => {
        void flush();
      },
      events.length ? 100 : 5000,
    );
  }
  function receive(event: ImplementationLiveEvent) {
    if (stopped || overflow) return;
    bytes += Buffer.byteLength(JSON.stringify(event));
    if (events.length >= 200 || bytes > 256 * 1024) {
      overflow = true;
      if (active) stop();
      return;
    }
    events.push(event);
    if (active && timer && events.length === 1) {
      clearTimeout(timer);
      schedule();
    }
  }
  const unsubscribe = subscribeImplementationEvents(
    params.organizationId,
    params.implementationId,
    receive,
  );
  function deliver(batch: ImplementationLiveEvent[]) {
    for (const event of batch) {
      if (stopped) return;
      params.send(event);
      if (isTerminalImplementationEvent(event)) {
        stop();
        return;
      }
    }
  }
  function take() {
    const batch = events;
    events = [];
    bytes = 0;
    return batch;
  }
  async function replay() {
    if (!params.replay) return true;
    while (!stopped) {
      const batch = await params.replay();
      if (!batch.length) return true;
      if (!(await params.authorize()) || stopped || overflow) return false;
      for (const row of batch) params.send(row.payload, row.cursor);
    }
    return false;
  }
  async function flush() {
    timer = undefined;
    const batch = take();
    try {
      const current = await params.authorize();
      if (!current || stopped || overflow) return stop();
      if (!(await replay())) return stop();
      if (batch.length) deliver(batch);
      // A completion on another Web replica never reaches the local emitter.
      // Drain its committed progress before closing on the authorized state.
      if (typeof current === "object" && isTerminalImplementationEvent(current))
        deliver([current]);
      else if (!batch.length) params.keepAlive?.();
      schedule();
    } catch {
      stop();
    }
  }
  try {
    const row = await params.readSnapshot();
    const initial = take();
    if (overflow) return stop();
    const allowed = await params.authorize();
    if (!allowed || overflow) return stop();
    params.onBeforeStream?.();
    if (!(await replay())) return stop();
    params.send({
      type: "state",
      state: row.state,
      phase: row.current_phase,
      cycle: row.cycle_count,
    });
    if (IMPLEMENTATION_TERMINAL_STATES.has(row.state)) {
      params.send({ type: "done" });
      return stop();
    }
    deliver(initial);
    if (stopped || !params.onClose) return stop();
    unbind = params.onClose(stop);
    schedule();
    await closed.promise;
  } finally {
    unsubscribe();
    clearTimeout(timer);
  }
}
