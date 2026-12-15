import { z } from "zod";
import { requireMember } from "../../../../../lib/identity";
import { body, limited, fail } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import {
  checkInterview,
  manageInterview,
  turnInterview,
  saveProposal,
  editInterviewAnswer,
} from "../../../../../domains/interviews/service";
import { publishInterview } from "../../../../../domains/interviews/publication";
import { interviewCommandSchema } from "../../../../../../shared/schemas/saved-interviews";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event),
    id = getRouterParam(event, "interviewId") || "";
  if (!z.uuid().safeParse(id).success) fail(404, "Intervista non trovata.");
  const input = await body(event, interviewCommandSchema, 256 * 1024);
  await limited(
    `interview-command:${event.context.organization?.id}:${actor.id}`,
    30,
  );
  const project = projectId(event);
  if (input.action === "model" || input.action === "delete")
    return manageInterview(actor.id, project, id, input);
  if (input.action === "check")
    return checkInterview(actor.id, project, id, input.revision);
  if (input.action === "editAnswer")
    return editInterviewAnswer(actor.id, project, id, input);
  if (input.action === "turn" || input.action === "propose")
    return turnInterview(actor.id, project, id, input);
  if (input.action === "proposal")
    return saveProposal(actor.id, project, id, input);
  const revision = input.proposal
    ? (
        await saveProposal(actor.id, project, id, {
          action: "proposal",
          revision: input.revision,
          proposal: input.proposal,
        })
      ).revision
    : input.revision;
  return publishInterview(
    actor.id,
    project,
    id,
    revision,
    !!input.retry,
    input.reconciliation,
  );
});
