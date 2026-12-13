import { subscriptionProviderSchema } from "./ai.ts";
import { z } from "zod";

export const interviewTurnSchema = z.strictObject({
  topic: z.string().trim().min(1).max(12000),
  mode: z.enum(["new", "existing"]),
  history: z
    .array(
      z.strictObject({
        question: z.string().min(1).max(4000),
        answer: z.string().min(1).max(12000),
      }),
    )
    .max(40),
  provider: z.enum(["openai", "google"]).or(subscriptionProviderSchema),
  model: z.string().trim().min(1).max(200),
  apiKey: z.string().min(1).max(4096),
});
const proposalItemSchema = z.strictObject({
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().min(1).max(16000),
  criteria: z.array(z.string().trim().min(1).max(2000)).min(1).max(30),
  openQuestions: z.array(z.string().trim().min(1).max(2000)).max(20).optional(),
});
const interviewReplySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("question"),
    question: z.string().trim().min(1).max(4000),
  }),
  proposalItemSchema.extend({
    kind: z.literal("proposal"),
    additionalTickets: z.array(proposalItemSchema).max(9).optional(),
  }),
]);
export const interviewOutputSchema = z.strictObject({
  executionId: z.uuid(),
  reply: interviewReplySchema,
  skillVersion: z.string().regex(/^[a-f0-9]{64}$/),
  consulted: z.array(
    z.strictObject({
      repositoryId: z.uuid(),
      commit: z.string().regex(/^[a-f0-9]{40,64}$/),
    }),
  ),
});
export type InterviewTurn = z.infer<typeof interviewTurnSchema>;

export const interviewProposalSchema = interviewReplySchema.options[1].omit({
  kind: true,
});
export type InterviewOutput = z.infer<typeof interviewOutputSchema>;
