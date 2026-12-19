import { setHeader } from "h3";
import { requireMember } from "../../../../../lib/identity";
import { projectId } from "../../../../../domains/projects/http";
import { implementationId } from "../../../../../domains/implementations/http";
import { transaction } from "../../../../../lib/database";
import { readImplementationRow } from "../../../../../domains/implementations/store";
import {
  bindLiveImplementationStream,
  streamImplementationEvents,
} from "../../../../../domains/implementations/events";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const id = implementationId(event);
  const project = projectId(event);
  const res = event.node.res;
  const send = (payload: unknown) => {
    if (!res.destroyed && res.writable) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };
  const end = () => {
    if (!res.destroyed && !res.writableEnded) res.end();
  };

  await streamImplementationEvents({
    implementationId: id,
    readSnapshot: () =>
      transaction((db) => readImplementationRow(db, actor.id, project, id)),
    onBeforeStream: () => {
      setHeader(event, "content-type", "text/event-stream; charset=utf-8");
      setHeader(event, "cache-control", "no-store");
      setHeader(event, "connection", "keep-alive");
      res.flushHeaders?.();
    },
    send,
    end,
    waitForClose: (earlyCleanup) =>
      new Promise<void>((resolve) => {
        const keepalive = setInterval(() => {
          if (!res.destroyed && res.writable) res.write(": keepalive\n\n");
        }, 15_000);
        let closed = false;
        let unsubscribeLive: () => void = () => undefined;
        const cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(keepalive);
          unsubscribeLive();
          earlyCleanup();
          resolve();
        };
        unsubscribeLive = bindLiveImplementationStream(id, send, cleanup);
        event.node.req.on("close", cleanup);
      }),
  });
});
