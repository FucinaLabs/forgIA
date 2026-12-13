import { z } from "zod";
import type { H3Event } from "h3";
import { getRouterParam } from "h3";
import { fail } from "../../lib/security";
export function repositoryId(event: H3Event) {
  const id = z.uuid().safeParse(getRouterParam(event, "repositoryId"));
  if (!id.success) fail(404, "Repository non trovato.");
  return id.data;
}
