import { z } from "zod";
import { globalCapabilityIds } from "../access/catalog";
import { allCapabilityIds } from "../access/capabilities";

export const profileIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const personAccessSchema = z
  .object({
    revision,
    profileIds: z
      .array(profileIdSchema)
      .max(32)
      .refine((ids) => new Set(ids).size === ids.length, "Ruolo duplicato."),
    overrides: z
      .array(
        z
          .object({
            capabilityId: z.enum(allCapabilityIds),
            effect: z.enum(["allow", "deny"]),
          })
          .strict(),
      )
      .max(allCapabilityIds.length)
      .refine(
        (values) =>
          new Set(values.map((value) => value.capabilityId)).size ===
          values.length,
        "Capability duplicata.",
      ),
  })
  .strict();

export const profileAccessSchema = z
  .object({
    revision,
    capabilityIds: z
      .array(z.enum(globalCapabilityIds))
      .max(globalCapabilityIds.length)
      .refine(
        (ids) => new Set(ids).size === ids.length,
        "Capability duplicata.",
      ),
  })
  .strict();
