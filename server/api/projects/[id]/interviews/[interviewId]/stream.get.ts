import { z } from "zod";
import { setHeader, sendStream } from "h3";
import { requireMember } from "../../../../../lib/identity";
import { fail } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import { openInterviewStream } from "../../../../../domains/interviews/service";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const id = getRouterParam(event, "interviewId") || "";
  if (!z.uuid().safeParse(id).success) fail(404, "Intervista non trovata.");
  const project = projectId(event);
  const controller = new AbortController();
  event.node.req.on("close", () => controller.abort());
  const upstream = await openInterviewStream(
    actor.id,
    project,
    id,
    controller.signal,
  );
  setHeader(event, "content-type", "text/event-stream; charset=utf-8");
  setHeader(event, "cache-control", "no-store");
  setHeader(event, "connection", "keep-alive");
  if (!upstream?.body) {
    return 'data: {"type":"done"}\n\n';
  }
  return sendStream(event, upstream.body);
});
