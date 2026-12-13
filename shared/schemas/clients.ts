import { pageSizeSchema } from "./pagination";
import { z } from "zod";

const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const clientFieldsSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Inserisci il nome.")
      .max(160, "Massimo 160 caratteri."),
    description: z.string().trim().max(4000, "Massimo 4000 caratteri."),
  })
  .strict();
export const clientUpdateSchema = clientFieldsSchema
  .extend({ revision })
  .strict();
export const clientRevisionSchema = z.object({ revision }).strict();
export const clientAccessSchema = z
  .object({ revision, isManager: z.literal(true) })
  .strict();
export const clientListSchema = z
  .object({
    state: z.enum(["active", "trash"]).default("active"),
    q: z.string().trim().max(160).default(""),
    name: z.string().trim().max(160).optional(),
    description: z.string().trim().max(160).optional(),
    pageSize: pageSizeSchema,
    page: z.coerce.number().int().min(1).max(100000).default(1),
  })
  .strict();
export const clientPersonLookupSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254, "Massimo 254 caratteri.")
      .pipe(z.email("Inserisci un indirizzo email valido.")),
  })
  .strict();

export const clientPersonSearchSchema = z
  .object({
    q: z.string().trim().toLowerCase().min(3).max(254),
  })
  .strict();
