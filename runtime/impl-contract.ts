import { z } from "zod";
import {
  implementationRoleSchema,
  implStepInputSchema,
  implStepOutputSchema,
  type ImplStepInput,
  type ImplStepOutput,
} from "../shared/schemas/implementations.ts";
import { runtimeTerminalStreamEvents } from "./contract.ts";

export {
  implStepInputSchema,
  implStepOutputSchema,
  type ImplStepInput,
  type ImplStepOutput,
};

export const IMPL_MAX_INPUT = 32 * 1024 * 1024;

export const implStreamEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("stage"),
    stage: z.enum(["starting", "thinking", "completed"]),
    role: implementationRoleSchema.optional(),
  }),
  z.strictObject({
    type: z.literal("text"),
    delta: z.string().max(16_384),
  }),
  z.strictObject({
    type: z.literal("thinking"),
    delta: z.string().max(16_384),
  }),
  z.strictObject({
    type: z.literal("tool"),
    tool: z.string().max(64),
    detail: z.string().max(240).optional(),
  }),
  ...runtimeTerminalStreamEvents,
]);
export type ImplStreamEvent = z.infer<typeof implStreamEventSchema>;
