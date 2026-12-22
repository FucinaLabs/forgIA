import { runnerEvents } from "../../../../../domains/runners/history";
import { getHeader, setHeader } from "h3";
import { requireMember } from "../../../../../lib/identity";
import { projectId } from "../../../../../domains/projects/http";
import { implementationId } from "../../../../../domains/implementations/http";
import { getDatabase, transaction } from "../../../../../lib/database";
import { readImplementationRow } from "../../../../../domains/implementations/store";
import { streamImplementationEvents } from "../../../../../domains/implementations/events";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const id = implementationId(event);
  const project = projectId(event);
  const res = event.node.res;
  const organizationId = event.context.organization!.id;
  // Never resolve a pool from the async context of the event publisher.
  const pool = getDatabase();
  const write = (text: string) => {
    if (
      !res.destroyed &&
      !res.writableEnded &&
      res.writable &&
      !res.write(text)
    )
      res.end();
  };
  await streamImplementationEvents({
    organizationId,
    implementationId: id,
    replay: runnerEvents(
      pool,
      organizationId,
      id,
      actor.id,
      getHeader(event, "last-event-id"),
    ),
    readSnapshot: () =>
      transaction(
        (db) => readImplementationRow(db, actor.id, project, id),
        pool,
      ),
    authorize: async () => {
      const current = await requireMember(event);
      if (
        current.id !== actor.id ||
        event.context.organization?.id !== organizationId
      )
        return false;
      const allowed = await pool.query(
        `SELECT i.state,i.current_phase,i.cycle_count FROM forgia_implementation i
        WHERE i.id=$1 AND i.project_id=$2
          AND forgia_project_can_read(i.project_id,$3)
          AND forgia_project_has_capability(i.project_id,$3,'project.update')`,
        [id, project, actor.id],
      );
      const row = allowed.rows[0];
      return row
        ? {
            type: "state" as const,
            state: row.state,
            phase: row.current_phase,
            cycle: row.cycle_count,
          }
        : false;
    },
    onBeforeStream: () => {
      setHeader(event, "content-type", "text/event-stream; charset=utf-8");
      setHeader(event, "cache-control", "no-store");
      setHeader(event, "connection", "keep-alive");
      res.flushHeaders?.();
    },
    send: (payload, cursor) =>
      write(
        (cursor ? `id: ${cursor}\n` : "") +
          `data: ${JSON.stringify(payload)}\n\n`,
      ),
    keepAlive: () => write(": keepalive\n\n"),
    end: () => {
      if (!res.destroyed && !res.writableEnded) res.end();
    },
    onClose: (close) => {
      if (res.destroyed || res.writableEnded) {
        close();
        return () => undefined;
      }
      res.once("close", close);
      return () => {
        res.off("close", close);
      };
    },
  });
});
