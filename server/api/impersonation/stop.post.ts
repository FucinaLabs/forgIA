import { rawSession } from "../../lib/identity";
import { body, fail } from "../../lib/security";
import { stopPreview } from "../../domains/access/impersonation";
import { z } from "zod";

export default defineEventHandler(async (event) => {
  const actual = await rawSession(event);
  if (!actual) fail(401, "Accedi per continuare.");
  await body(event, z.strictObject({}));
  await stopPreview(actual.sessionId, actual.user.id);
  return { active: false };
});
