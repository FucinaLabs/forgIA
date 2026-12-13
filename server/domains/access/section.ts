import type pg from "pg";
import { getContext } from "unctx";
import type { H3Event } from "h3";
import type { GlobalCapabilityId } from "../../../shared/access/catalog";
import { assertGlobalCapability } from "./service";

/** Recheck the request's section permission after taking the mutation lock. */
export async function assertRequestSection(db: pg.PoolClient) {
  const event = getContext<{ event: H3Event }>("nitro-app").tryUse()?.event;
  const section = event?.context.sectionAuthorization as
    { actorId: string; capability: GlobalCapabilityId } | undefined;
  if (section)
    await assertGlobalCapability(db, section.actorId, section.capability);
}
