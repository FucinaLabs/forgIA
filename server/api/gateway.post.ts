import { setHeader, getHeader } from "h3";
import { z } from "zod";
import { command } from "../../shared/schemas/gateway";
import { getRootDatabase, getDatabase } from "../lib/database";
import { requireMember, currentSession } from "../lib/identity";
import {
  audit,
  checkOrigin,
  fail,
  limited,
  readBoundedBody,
} from "../lib/security";
import { exchangeCredential, gatewayOnline } from "../domains/gateway/channel";

const input = z.union([
  z.strictObject({ action: z.literal("status"), domain: z.uuid().optional() }),
  command,
]);
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  const actor = await requireMember(event);
  const org = event.context.organization!.id;
  checkOrigin(event);
  await limited("gateway:" + org + ":" + actor.id, 60);
  if (!getHeader(event, "content-type")?.startsWith("application/json"))
    fail(415, "Inviare dati JSON.");
  // Do not register any content from this endpoint in request diagnostics.
  const raw = await readBoundedBody(event, 40000);
  let data: z.infer<typeof input>;
  try {
    data = input.parse(JSON.parse(raw.toString("utf8")));
  } catch {
    fail(400, "Dati JSON non validi.");
  }
  if (data.action === "status")
    return {
      configured: !!process.env.FORGIA_GATEWAY_DIRECTORY,
      online: data.domain ? await gatewayOnline(data.domain, org) : false,
    };
  const request = data.intent;
  if (request.organization !== org || request.actor !== actor.id)
    fail(403, "Operazione non autorizzata.");
  const authorize = async () => {
    const session = await currentSession(event);
    if (
      !session?.ready ||
      session.preview ||
      session.user.id !== actor.id ||
      !event.context.organizationMember ||
      event.context.organization?.id !== org
    )
      fail(403, "Operazione non autorizzata.");
    const fresh = await getRootDatabase().query(
      `SELECT 1 FROM session WHERE id=$1 AND "userId"=$2 AND "mfaVerified" AND "createdAt">clock_timestamp()-interval '5 minutes' AND "expiresAt">clock_timestamp()`,
      [session.sessionId, actor.id],
    );
    if (!fresh.rowCount) fail(403, "Accedi di nuovo per continuare.");
  };
  await authorize();
  const db = getDatabase();
  const action = "gateway." + request.operation + "." + data.action;
  await audit(db, actor.id, action + ".requested", request.connection);
  const reply = await exchangeCredential(data, authorize);
  await authorize();
  await audit(db, actor.id, action + ".confirmed", request.connection);
  return reply;
});
