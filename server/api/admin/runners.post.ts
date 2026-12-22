import { readFile } from "node:fs/promises";
import { setHeader } from "h3";
import { runnerAdminCommand } from "../../../shared/schemas/runner";
import { currentSession, requireAdmin } from "../../lib/identity";
import { body, fail } from "../../lib/security";
import { manage } from "../../domains/runners/registry";
import { timing } from "../../domains/runners/config";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  if ((await currentSession(event))?.preview)
    fail(403, "Operazione non autorizzata.");
  setHeader(event, "Cache-Control", "no-store");
  const command = await body(event, runnerAdminCommand);
  const ca =
    timing.mode === "off"
      ? undefined
      : await readFile("/var/lib/forgia/runner-ca/authority/ca.pem", "utf8");
  return manage(
    actor.id,
    event.context.organization!.id,
    command,
    timing.mode,
    ca,
  );
});
