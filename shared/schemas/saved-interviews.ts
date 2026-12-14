import { z } from "zod";
import { aiProviderSchema } from "./ai";
import {
  interviewProposalSchema,
  type InterviewTurn,
  type InterviewOutput,
  type InterviewUsage,
} from "./interviews";

const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const interviewAiSelectionSchema = z.strictObject({
  provider: aiProviderSchema,
  model: z.string().min(1).max(200),
  revision: version,
});
export const interviewCreateSchema = z
  .strictObject({
    connectionId: z.uuid(),
    ticketId: z
      .string()
      .regex(/^\d{1,15}$/)
      .optional(),
    topic: z.string().trim().max(8000).default(""),
    useProjectKnowledge: z.boolean().default(true),
    ai: interviewAiSelectionSchema.optional(),
  })
  .refine(
    (value) => !!value.ticketId || !!value.topic,
    "Controlla questo campo.",
  );
export const interviewCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("delete"), revision: version }),
  z.strictObject({
    action: z.literal("model"),
    revision: version,
    ai: interviewAiSelectionSchema,
  }),
  z.strictObject({ action: z.literal("check"), revision: version }),
  z.strictObject({
    action: z.literal("editAnswer"),
    revision: version,
    index: z.number().int().min(0).max(39),
    answer: z.string().trim().min(1).max(12000),
  }),
  z.strictObject({
    action: z.literal("turn"),
    ai: interviewAiSelectionSchema.optional(),
    revision: version,
    answer: z.string().trim().max(12000).default(""),
    contextOnly: z.boolean().default(false),
    acceptAvailableCopy: z.boolean().default(false),
  }),
  z.strictObject({
    action: z.literal("proposal"),
    revision: version,
    proposal: interviewProposalSchema,
  }),
  z.strictObject({
    action: z.literal("publish"),
    revision: version,
    confirmed: z.literal(true),
    retry: z.boolean().optional(),
    proposal: interviewProposalSchema.optional(),
    reconciliation: z
      .union([
        z.strictObject({ ticketId: z.string().regex(/^\d{1,15}$/) }),
        z.strictObject({ notPublished: z.literal(true) }),
      ])
      .optional(),
  }),
]);
export type InterviewCreate = z.infer<typeof interviewCreateSchema>;
export type InterviewCommand = z.infer<typeof interviewCommandSchema>;
export const interviewLinkAttachmentSchema = z.strictObject({
  kind: z.literal("link"),
  url: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine((value) => {
      try {
        const parsed = new URL(value);
        return (
          (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          !parsed.username &&
          !parsed.password
        );
      } catch {
        return false;
      }
    }, "Inserisci un URL http o https valido senza credenziali."),
  name: z.string().trim().max(240).optional(),
});
export interface InterviewAttachment {
  id: string;
  kind: "image" | "text" | "link";
  name: string;
  mimeType: string;
  sizeBytes: number;
  url: string | null;
  createdAt: string;
}
export interface InterviewSource {
  id: string;
  name: string;
  commit: string;
  revision: number;
  freshness: "current" | "stale" | "unknown";
}
export interface SavedInterview {
  progress?: string;
  id: string;
  connectionId: string | null;
  mode: "new" | "existing";
  topic: string;
  provider: InterviewTurn["provider"];
  model: string;
  state:
    | "ready"
    | "running"
    | "question"
    | "proposal"
    | "publishing"
    | "published"
    | "uncertain";
  revision: number;
  draftAnswer: string;
  usage: InterviewUsage | null;
  history: {
    kind?: "note";
    question: string;
    answer: string;
    questionAt?: string;
    answerAt?: string;
    attachments?: Pick<InterviewAttachment, "id" | "kind" | "name" | "url">[];
    skillVersion: string;
    consulted: InterviewOutput["consulted"];
  }[];
  output:
    | (InterviewOutput & {
        contextDirty?: boolean;
        pendingContext?: boolean;
        priorDraft?: string;
        questionAt?: string;
        pendingAnswerAt?: string;
        priorDraftAt?: string;
        pendingPublication?: number;
        publicationVersion?: 1;
        publishedTickets?: import("./ticketing").Ticket[];
      })
    | null;
  sourceCheck: InterviewSource[] | null;
  originalTicket: import("./ticketing").Ticket | null;
  publishedTicket: import("./ticketing").Ticket | null;
  useProjectKnowledge: boolean;
  attachments?: InterviewAttachment[];
  updatedAt: string;
}

export interface InterviewSummary {
  mode: SavedInterview["mode"];
  id: string;
  connectionId: string | null;
  title: string;
  state: SavedInterview["state"];
  updatedAt: string;
}
