import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { oauthCredentialSchema } from "../shared/schemas/ai.ts";

export async function createBearerAuthorizer(): Promise<
  (header: string | undefined) => boolean
> {
  const token = (
    await readFile(
      process.env.FORGIA_PI_TOKEN_FILE || "/run/secrets/pi-runtime-token",
      "utf8",
    )
  ).trim();
  if (token.length < 32) throw new Error("runtime-token-required");
  const previousToken = process.env.FORGIA_PI_TOKEN_PREVIOUS?.trim() || "";
  if (previousToken && previousToken.length < 32) {
    throw new Error("runtime-previous-token-invalid");
  }
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const expected = [
    digest(`Bearer ${token}`),
    ...(previousToken ? [digest(`Bearer ${previousToken}`)] : []),
  ];
  return (header: string | undefined) => {
    const actual = digest(header || "");
    return expected.some((candidate) => timingSafeEqual(candidate, actual));
  };
}
import { z } from "zod";
import { DEFAULT_AI_EXCLUSIONS } from "../shared/schemas/ai-exclusions.ts";
import {
  interviewTurnSchema,
  interviewOutputSchema,
} from "../shared/schemas/interviews.ts";

export const MAX_INPUT = 32 * 1024 * 1024;
const knowledgeEntries = z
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
  .optional();

export const interviewInput = interviewTurnSchema.extend({
  supportsHierarchy: z.boolean().optional(),
  sessionKey: z.uuid().optional(),
  sessionEpoch: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  forceProposal: z.boolean().optional(),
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
        path: z.string().regex(/^[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9-]{36}$/),
        rules: z
          .array(z.string().max(256))
          .max(410)
          .default([...DEFAULT_AI_EXCLUSIONS]),
      }),
    )
    .min(1)
    .max(50),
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
  projectKnowledge: knowledgeEntries,
  organizationKnowledge: knowledgeEntries,
});
export type InterviewInput = z.infer<typeof interviewInput>;
export const interviewReply = interviewOutputSchema.shape.reply;
export const interviewOutput = interviewOutputSchema.omit({
  executionId: true,
});

export const runtimeStreamEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("stage"),
    stage: z.enum(["queued", "preparing", "starting", "thinking", "completed"]),
    queuePosition: z.number().int().min(1).max(100).optional(),
    queueLength: z.number().int().min(1).max(100).optional(),
  }),
  z.strictObject({
    type: z.literal("text"),
    delta: z.string().max(16384),
  }),
  z.strictObject({
    type: z.literal("thinking"),
    delta: z.string().max(16384),
  }),
  z.strictObject({
    type: z.literal("tool"),
    tool: z.enum(["read", "grep", "find", "ls", "fetch_url", "propose_ticket"]),
    detail: z.string().max(240).optional(),
  }),
  z.strictObject({ type: z.literal("done") }),
  z.strictObject({ type: z.literal("error"), code: z.string().max(64) }),
]);
export type RuntimeStreamEvent = z.infer<typeof runtimeStreamEventSchema>;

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
