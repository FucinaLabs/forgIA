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
  implementationId: string,
  listener: Listener,
): () => void {
  let set = listeners.get(implementationId);
  if (!set) {
    set = new Set();
    listeners.set(implementationId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) listeners.delete(implementationId);
  };
}

export function emitImplementationEvent(
  implementationId: string,
  event: ImplementationLiveEvent,
): void {
  const set = listeners.get(implementationId);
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

/**
 * Subscribe to live events BEFORE reading the DB snapshot so any terminal event
 * emitted during the async snapshot read is buffered and delivered in order.
 */
export async function streamImplementationEvents<
  T extends { state: string; current_phase: string; cycle_count: number },
>(params: {
  implementationId: string;
  readSnapshot: () => Promise<T>;
  onBeforeStream?: () => void;
  send: (payload: unknown) => void;
  end: () => void;
  waitForClose?: (cleanup: () => void) => Promise<void>;
}): Promise<void> {
  const buffered: ImplementationLiveEvent[] = [];
  const earlyUnsubscribe = subscribeImplementationEvents(
    params.implementationId,
    (ev) => {
      if (buffered.length < 200) buffered.push(ev);
    },
  );

  let row: T;
  try {
    row = await params.readSnapshot();
  } catch (error) {
    earlyUnsubscribe();
    throw error;
  }

  params.onBeforeStream?.();
  params.send({
    type: "state",
    state: row.state,
    phase: row.current_phase,
    cycle: row.cycle_count,
  });

  if (IMPLEMENTATION_TERMINAL_STATES.has(row.state)) {
    earlyUnsubscribe();
    params.send({ type: "done" });
    params.end();
    return;
  }

  for (const ev of buffered) {
    params.send(ev);
    if (isTerminalImplementationEvent(ev)) {
      earlyUnsubscribe();
      params.end();
      return;
    }
  }
  buffered.length = 0;

  if (!params.waitForClose) {
    earlyUnsubscribe();
    params.end();
    return;
  }

  earlyUnsubscribe();
  await params.waitForClose(() => {
    params.end();
  });
  return;
}

export function bindLiveImplementationStream(
  implementationId: string,
  send: (payload: unknown) => void,
  onTerminal: () => void,
): () => void {
  return subscribeImplementationEvents(implementationId, (ev) => {
    send(ev);
    if (isTerminalImplementationEvent(ev)) onTerminal();
  });
}
