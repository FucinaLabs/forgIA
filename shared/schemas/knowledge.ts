import { z } from "zod";

export const knowledgeCategories = [
  "architecture",
  "domain",
  "decisions",
  "conventions",
  "other",
] as const;

export type KnowledgeCategory = (typeof knowledgeCategories)[number];

export const MAX_KNOWLEDGE_DOCUMENTS = 20;
export const MAX_KNOWLEDGE_CONTENT_BYTES = 64 * 1024;
export const MAX_KNOWLEDGE_TOTAL_BYTES = 256 * 1024;

export function knowledgeByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

const knowledgeTitleSchema = z
  .string()
  .trim()
  .min(1, "Inserisci un titolo.")
  .max(160, "Massimo 160 caratteri.");

const knowledgeContentSchema = z
  .string()
  .trim()
  .min(1, "Inserisci il contenuto del documento.")
  .refine(
    (value) => knowledgeByteLength(value) <= MAX_KNOWLEDGE_CONTENT_BYTES,
    "Il documento supera il limite di 64 KiB.",
  );

export const projectKnowledgeInputSchema = z.strictObject({
  title: knowledgeTitleSchema,
  category: z.enum(knowledgeCategories).default("other"),
  content: knowledgeContentSchema,
  enabled: z.boolean().default(true),
});

export const projectKnowledgePatchSchema = z
  .strictObject({
    title: knowledgeTitleSchema.optional(),
    category: z.enum(knowledgeCategories).optional(),
    content: knowledgeContentSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.title !== undefined ||
      value.category !== undefined ||
      value.content !== undefined ||
      value.enabled !== undefined,
    "Nessuna modifica specificata.",
  );

export interface ProjectKnowledgeItem {
  id: string;
  projectId: string;
  title: string;
  category: KnowledgeCategory;
  content: string;
  enabled: boolean;
  byteLength: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectKnowledgeList {
  items: ProjectKnowledgeItem[];
  enabledCount: number;
  totalBytes: number;
  maxDocuments: number;
  maxTotalBytes: number;
  canManage: boolean;
}
