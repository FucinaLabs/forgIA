import { z } from "zod";

export const DEFAULT_AI_EXCLUSIONS = [
  ".git/",
  "node_modules/",
  ".env*",
  "*.pem",
  "*.key",
  "id_rsa*",
  "id_ed25519*",
  ".npmrc",
  ".pypirc",
] as const;
export const AI_EXCLUSION_FILE = ".forgiaignore";
export const AI_EXCLUSION_MAX_BYTES = 8192;
function utf8Size(value: string) {
  let bytes = 0;
  for (const char of value) {
    const point = char.codePointAt(0)!;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return bytes;
}

const rule = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine(
    (value) =>
      !/[\x00-\x1f\x7f\\!#\[\]{}]/.test(value) &&
      value !== "/" &&
      !value.includes("//") &&
      value.split("/").every((part) => part !== "." && part !== ".."),
    "Usa percorsi relativi e i caratteri * e ?. Le negazioni non sono ammesse.",
  );
export const aiExclusionRulesSchema = z
  .array(rule)
  .max(100)
  .refine(
    (rules) => utf8Size(rules.join("\n")) <= AI_EXCLUSION_MAX_BYTES,
    "Le esclusioni superano il limite consentito.",
  );
export function parseAiExclusionText(text: string): string[] {
  return aiExclusionRulesSchema.parse(
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#")),
  );
}
export const aiExclusionUpdateSchema = z.strictObject({
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  rules: aiExclusionRulesSchema,
});
export const aiExclusionEditorSchema = z.strictObject({
  text: z
    .string()
    .max(AI_EXCLUSION_MAX_BYTES)
    .refine((value) => {
      try {
        parseAiExclusionText(value);
        return true;
      } catch {
        return false;
      }
    }, "Usa una regola per riga, con percorsi relativi e i caratteri * e ?. Le negazioni non sono ammesse."),
});
export const interviewExclusionPolicySchema = z.strictObject({
  version: z.literal(1),
  capturedAt: z.iso.datetime().nullable(),
  repositories: z
    .array(
      z.strictObject({
        id: z.uuid(),
        rules: z.array(rule).max(410),
      }),
    )
    .max(50),
});
export type InterviewExclusionPolicy = z.infer<
  typeof interviewExclusionPolicySchema
>;
export interface AiExclusionsView {
  revision: number;
  rules: string[];
  inherited: {
    source: "built-in" | "installation" | "organization" | "repository-file";
    rules: string[];
  }[];
}
