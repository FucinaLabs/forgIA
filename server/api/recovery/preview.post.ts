import { z } from "zod";
import { previewRecoveryToken } from "../../domains/access/recovery";
import { body, clientAddress, limited } from "../../lib/security";

export default defineEventHandler(async (event) => {
  const input = await body(
    event,
    z.object({ token: z.string().min(40).max(100) }).strict(),
  );
  await limited(`recovery-preview:${clientAddress(event)}`, 30, 60);
  return previewRecoveryToken(input.token);
});
