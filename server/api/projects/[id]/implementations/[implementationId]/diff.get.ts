import { getQuery, setHeader } from "h3";
import { z } from "zod";
import { requireMember } from "../../../../../lib/identity";
import { fail } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import { implementationId } from "../../../../../domains/implementations/http";
import { getImplementationDiff } from "../../../../../domains/implementations/service";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const id = implementationId(event);
  const query = z
    .strictObject({
      repositoryId: z.uuid(),
      download: z.enum(["1", "0"]).optional(),
    })
    .safeParse(getQuery(event));
  if (!query.success) fail(400, "Controlla questo campo.");
  const payload = await getImplementationDiff(
    actor.id,
    projectId(event),
    id,
    query.data.repositoryId,
  );
  if (query.data.download === "1") {
    const safeName = payload.repositoryName
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .slice(0, 64);
    setHeader(event, "content-type", "text/x-diff; charset=utf-8");
    setHeader(
      event,
      "content-disposition",
      `attachment; filename="${safeName || "changes"}.patch"`,
    );
    setHeader(event, "x-content-type-options", "nosniff");
    setHeader(event, "cache-control", "no-store");
    return payload.diff;
  }
  return payload;
});
