import type { H3Event } from "h3";
import { z } from "zod";
import { fail } from "../../lib/security";

export function implementationId(event: H3Event): string {
  const id = getRouterParam(event, "implementationId") || "";
  if (!z.uuid().safeParse(id).success)
    fail(404, "Implementazione non trovata.");
  return id;
}
