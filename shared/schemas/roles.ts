import { z } from "zod";
import { allCapabilityIds } from "../access/capabilities";
import { projectCapabilityIds } from "../access/projects";

export const roleScopeSchema = z.enum(["company", "project"]);
const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .transform((value) => value.normalize("NFC"));
const capabilities = <T extends readonly [string, ...string[]]>(ids: T) =>
  z
    .array(z.enum(ids))
    .max(ids.length)
    .refine(
      (values) => new Set(values).size === values.length,
      "Capability duplicata.",
    );
export const roleFieldsSchema = z.discriminatedUnion("scope", [
  z
    .object({
      scope: z.literal("company"),
      name,
      capabilityIds: capabilities(allCapabilityIds),
    })
    .strict(),
  z
    .object({
      scope: z.literal("project"),
      name,
      capabilityIds: capabilities(projectCapabilityIds),
    })
    .strict(),
]);
export const roleUpdateSchema = z
  .object({
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    fields: roleFieldsSchema,
  })
  .strict();
