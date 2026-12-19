import { requireMember } from "../../../../../lib/identity";
import { body, limited } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import { implementationId } from "../../../../../domains/implementations/http";
import {
  cancelImplementation,
  deleteImplementation,
  followupImplementation,
  resumeImplementation,
  updateImplementationBranch,
} from "../../../../../domains/implementations/service";
import {
  pushImplementation,
  reconcileImplementationPush,
} from "../../../../../domains/implementations/push";
import { implementationCommandSchema } from "../../../../../../shared/schemas/implementations";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const id = implementationId(event);
  const input = await body(event, implementationCommandSchema, 256 * 1024);
  await limited(
    `impl-command:${event.context.organization?.id}:${actor.id}`,
    30,
  );
  const project = projectId(event);
  switch (input.action) {
    case "followup":
      return followupImplementation(actor.id, project, id, input);
    case "resume":
      return resumeImplementation(actor.id, project, id, input);
    case "cancel":
      return cancelImplementation(actor.id, project, id, input.revision);
    case "updateBranch":
      return updateImplementationBranch(actor.id, project, id, input);
    case "push":
      return pushImplementation(actor.id, project, id, input);
    case "reconcile":
      return reconcileImplementationPush(actor.id, project, id, input);
    case "delete":
      return deleteImplementation(actor.id, project, id, input.revision);
  }
});
