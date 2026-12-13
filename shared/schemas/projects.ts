import { pageSizeSchema } from "./pagination";
import { z } from "zod";
import { projectCapabilityIds } from "../access/projects";
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const personId = z.string().min(1).max(128);
export const projectFieldsSchema = z
  .object({
    name: z.string().trim().min(1, "Inserisci il nome.").max(160),
    description: z.string().trim().max(4000),
  })
  .strict();
export const projectCreateSchema = projectFieldsSchema
  .extend({ clientId: z.uuid() })
  .strict();
export const projectUpdateSchema = projectFieldsSchema
  .extend({ revision })
  .strict();
export const projectRevisionSchema = z.object({ revision }).strict();
export const projectTransferSchema = z
  .object({ revision, clientId: z.uuid() })
  .strict();
export const projectPersonSchema = z
  .object({
    revision,
    personId,
    confirmReadmission: z.boolean().default(false),
  })
  .strict();
export const projectAdminSchema = z
  .object({ revision, personId, isProjectAdmin: z.boolean() })
  .strict();
export const projectSelfResetSchema = z
  .object({ revision, capabilityId: z.enum(projectCapabilityIds) })
  .strict();
export const projectAccessSchema = z
  .object({
    revision,
    profileIds: z
      .array(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/))
      .max(32)
      .refine((ids) => new Set(ids).size === ids.length),
    overrides: z
      .array(
        z
          .object({
            capabilityId: z.enum(projectCapabilityIds),
            effect: z.enum(["allow", "deny"]),
          })
          .strict(),
      )
      .max(projectCapabilityIds.length)
      .refine(
        (values) =>
          new Set(values.map((value) => value.capabilityId)).size ===
          values.length,
      ),
  })
  .strict();
export const projectProfileSchema = z
  .object({
    revision,
    capabilityIds: z
      .array(z.enum(projectCapabilityIds))
      .max(projectCapabilityIds.length)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .strict();
export const projectListSchema = z
  .object({
    state: z.enum(["active", "archived", "trash", "all"]).default("active"),
    q: z.string().trim().max(160).default(""),
    name: z.string().trim().max(160).optional(),
    description: z.string().trim().max(160).optional(),
    clientName: z.string().trim().max(160).optional(),
    pageSize: pageSizeSchema,
    page: z.coerce.number().int().min(1).max(100000).default(1),
    clientId: z.uuid().optional(),
    ticketingSystemId: z.uuid().optional(),
  })
  .strict();
export const projectSearchSchema = z
  .object({
    q: z.string().trim().max(160).default(""),
    page: z.coerce.number().int().min(1).max(100000).default(1),
  })
  .strict();
export const projectLookupSchema = z
  .object({ email: z.email().trim().toLowerCase().max(254) })
  .strict();
