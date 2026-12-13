import { z } from "zod";
import { requireMember, currentSession } from "../../../../lib/identity";
import {
  startJiraLogin,
  jiraLoginStatus,
} from "../../../../domains/ticketing/jira-login";
import { body, limited, fail } from "../../../../lib/security";
import {
  saveSystemCredential,
  removeSystem,
  externalProjects,
  externalIssueTypes,
} from "../../../../domains/ticketing/systems";
import {
  ticketingCredentialSchema,
  ticketingProjectSearchSchema,
} from "../../../../../shared/schemas/ticketing";
const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("issue-types"),
    externalProject: z.string().regex(/^\d{1,15}$/),
  }),
  z.object({ action: z.literal("jira-login") }),
  z.object({ action: z.literal("jira-status"), id: z.uuid() }),
  z.object({ action: z.literal("jira-cancel"), id: z.uuid() }),
  z.object({
    action: z.literal("credential"),
    ...ticketingCredentialSchema.shape,
  }),
  z.object({ action: z.literal("remove-credential") }),
  z.object({ action: z.literal("delete") }),
  z.object({
    action: z.literal("projects"),
    ...ticketingProjectSearchSchema.shape,
  }),
]);
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, schema);
  const id = getRouterParam(event, "systemId") || "";
  if (!z.uuid().safeParse(id).success)
    fail(404, "Sistema di ticketing non trovato.");
  await limited(`ticketing-systems:${actor.id}`, 90);
  if (
    [
      "jira-login",
      "jira-status",
      "jira-cancel",
      "credential",
      "remove-credential",
    ].includes(input.action)
  ) {
    const session = await currentSession(event);
    if (!session?.ready || session.preview)
      fail(
        403,
        "Torna al tuo account per modificare le credenziali personali.",
      );
    if (input.action === "jira-login")
      return startJiraLogin(actor.id, id, session.sessionId);
    if (input.action === "jira-status" || input.action === "jira-cancel")
      return jiraLoginStatus(
        actor.id,
        id,
        session.sessionId,
        input.id,
        input.action === "jira-cancel",
      );
  }
  if (input.action === "credential")
    return saveSystemCredential(actor.id, id, input.key);
  if (input.action === "projects") return externalProjects(actor.id, id, input);
  if (input.action === "issue-types")
    return externalIssueTypes(actor.id, id, input.externalProject);
  return removeSystem(actor.id, id, input.action === "remove-credential");
});
