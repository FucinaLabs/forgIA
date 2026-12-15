import { requireMember } from "../../lib/identity";
import { body, limited } from "../../lib/security";
import { aiCommandSchema } from "../../../shared/schemas/ai";
import { aiCommand } from "../../domains/ai/service";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event),
    input = await body(event, aiCommandSchema);
  await limited(
    `ai:${event.context.organization?.id}:${actor.id}:${input.action}`,
    input.action === "poll" ? 300 : 30,
  );
  return aiCommand(actor.id, input);
});
