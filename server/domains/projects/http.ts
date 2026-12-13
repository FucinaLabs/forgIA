import { getRouterParam, type H3Event } from "h3";
import { z } from "zod";
import { fail } from "../../lib/security";
export function projectId(event: H3Event) {
  const result = z.uuid().safeParse(getRouterParam(event, "id"));
  if (!result.success) fail(404, "Progetto non trovato.");
  return result.data;
}
