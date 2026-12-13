import type { H3Event } from "h3";
import type { GlobalCapabilityId } from "../../../shared/access/catalog";
import { requireMember } from "../../lib/identity";
import { getDatabase } from "../../lib/database";
import { assertGlobalCapability } from "./service";

export async function requireGlobalCapability(
  event: H3Event,
  capabilityId: GlobalCapabilityId,
) {
  const person = await requireMember(event);
  await assertGlobalCapability(getDatabase(), person.id, capabilityId);
  return person;
}
