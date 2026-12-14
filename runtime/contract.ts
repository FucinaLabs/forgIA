import { oauthCredentialSchema } from "../shared/schemas/ai.ts";
import { z } from "zod";
import {
  interviewTurnSchema,
  interviewOutputSchema,
} from "../shared/schemas/interviews.ts";

export const MAX_INPUT = 48 * 1024 * 1024;
export const interviewInput = interviewTurnSchema.extend({
  supportsHierarchy: z.boolean().optional(),
  sessionKey: z.uuid().optional(),
  jobId: z.uuid().optional(),
  provider: z.enum([
    "openai",
    "anthropic",
    "google",
    "openai-codex",
    "github-copilot",
    "opencode",
    "openai-compatible",
    "fixture",
  ]),
  model: z.string().min(1).max(200),
  baseUrl: z.string().max(512).optional(),
  apiKey: z.string().max(4096),
  credential: oauthCredentialSchema.optional(),
  repositories: z
    .array(
      z.strictObject({
        id: z.uuid(),
        name: z.string().min(1).max(160),
        commit: z.string().regex(/^[a-f0-9]{40,64}$/),
        archive: z
          .string()
          .min(1)
          .max(44 * 1024 * 1024),
      }),
    )
    .min(1)
    .max(20),
  attachments: z
    .strictObject({
      images: z
        .array(
          z.strictObject({
            name: z.string().min(1).max(240),
            mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
            data: z
              .string()
              .min(1)
              .max(6 * 1024 * 1024),
          }),
        )
        .max(5),
      documents: z
        .array(
          z.strictObject({
            kind: z.enum(["text", "link"]),
            name: z.string().min(1).max(240),
            url: z.string().max(2048).optional(),
            content: z.string().max(262144),
          }),
        )
        .max(10),
    })
    .optional(),
  projectKnowledge: z
    .array(
      z.strictObject({
        title: z.string().min(1).max(160),
        category: z.enum([
          "architecture",
          "domain",
          "decisions",
          "conventions",
          "other",
        ]),
        content: z.string().min(1).max(65536),
      }),
    )
    .max(20)
    .optional(),
});
export type InterviewInput = z.infer<typeof interviewInput>;
export const interviewReply = interviewOutputSchema.shape.reply;
export const interviewOutput = interviewOutputSchema.omit({
  executionId: true,
});

export async function readJson(
  stream: AsyncIterable<Uint8Array>,
  limit = MAX_INPUT,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new Error("input-limit");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
