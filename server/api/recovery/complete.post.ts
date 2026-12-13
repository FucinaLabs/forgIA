import { z } from "zod";
import { completeRecovery } from "../../domains/access/recovery";
import { body, clientAddress, limited } from "../../lib/security";

export default defineEventHandler(async (event) => {
  const input = await body(
    event,
    z
      .object({
        token: z.string().min(40).max(100),
        password: z.string().min(12).max(128),
      })
      .strict(),
  );
  await limited(`recovery-complete:${clientAddress(event)}`, 10, 300);
  return completeRecovery(input.token, input.password);
});
