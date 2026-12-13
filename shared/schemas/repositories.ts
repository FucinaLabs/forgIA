import { z } from "zod";
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const repositoryInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  url: z.string().min(1).max(4096),
  visibility: z.enum(["public", "private"]),
  username: z
    .string()
    .trim()
    .max(254)
    .regex(/^[^\r\n\0]*$/),
  token: z
    .string()
    .max(2048)
    .regex(/^[^\r\n\0]*$/),
  credentialMode: z.enum(["temporary", "saved"]),
  referenceBranch: z
    .string()
    .trim()
    .max(255)
    .refine(
      (value) =>
        !value ||
        (value !== "@" &&
          !value.startsWith("-") &&
          !value.startsWith("/") &&
          !value.endsWith("/") &&
          !value.endsWith(".") &&
          !value.includes("..") &&
          !value.includes("//") &&
          !value.includes("@{") &&
          !/[\x00-\x20\x7f~^:?*\[\\]/.test(value) &&
          value
            .split("/")
            .every((part) => !part.startsWith(".") && !part.endsWith(".lock"))),
      "Controlla questo campo.",
    )
    .default(""),
  revision: revision.optional(),
});
export const repositorySyncSchema = z.strictObject({
  revision,
  token: repositoryInputSchema.shape.token.default(""),
});
export const repositoryDeleteSchema = z.strictObject({ revision });
export type RepositoryInput = z.infer<typeof repositoryInputSchema>;
export interface RepositoryRecord {
  id: string;
  name: string;
  url: string;
  visibility: "public" | "private";
  username: string;
  hasCredential: boolean;
  referenceBranch: string | null;
  revision: number;
  checkedAt: string;
  headOid: string | null;
  syncedAt: string | null;
}
export interface RepositoryProbe {
  branches: string[];
  defaultBranch: string | null;
  empty: boolean;
}
