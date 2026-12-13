import { z } from "zod";
export const subscriptionProviderSchema = z.enum([
  "openai-codex",
  "anthropic",
  "github-copilot",
]);
export type SubscriptionProvider = z.infer<typeof subscriptionProviderSchema>;
export const subscriptionLabels: Record<SubscriptionProvider, string> = {
  "openai-codex": "ChatGPT",
  anthropic: "Claude",
  "github-copilot": "GitHub Copilot",
};
// Internal transport only: never return this record to a browser.
export const oauthCredentialSchema = z.looseObject({
  type: z.literal("oauth"),
  refresh: z.string().max(16384),
  access: z.string().min(1).max(16384),
  expires: z.number().finite(),
});
const aiModelSchema = z.strictObject({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(240),
  supportsImages: z.boolean().optional(),
});
export const aiModelsSchema = z.array(aiModelSchema).max(500);
export interface AiConnection {
  provider: SubscriptionProvider;
  model: string;
  models: z.infer<typeof aiModelsSchema>;
  revision: number;
  isDefault: boolean;
}
export const aiCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("start"),
    provider: subscriptionProviderSchema,
  }),
  z.strictObject({ action: z.literal("poll"), id: z.uuid() }),
  z.strictObject({
    action: z.literal("answer"),
    id: z.uuid(),
    step: z.uuid(),
    answer: z.string().max(8192),
  }),
  z.strictObject({ action: z.literal("cancel"), id: z.uuid() }),
  z.strictObject({
    action: z.literal("configure"),
    provider: subscriptionProviderSchema,
    revision: z.number().int().min(0),
    model: z.string().min(1).max(200),
    isDefault: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("disconnect"),
    provider: subscriptionProviderSchema,
    revision: z.number().int().min(0),
  }),
]);
export const aiLoginStateSchema = z.strictObject({
  id: z.uuid(),
  state: z.enum(["pending", "complete", "failed"]),
  url: z
    .url()
    .refine((value) => new URL(value).protocol === "https:")
    .optional(),
  code: z.string().max(200).optional(),
  message: z.string().max(2000).optional(),
  prompt: z
    .strictObject({
      id: z.uuid(),
      type: z.enum(["text", "secret", "select", "manual_code"]),
      message: z.string().max(2000),
      options: z
        .array(z.strictObject({ id: z.string(), label: z.string() }))
        .optional(),
    })
    .optional(),
});
export type AiLoginState = z.infer<typeof aiLoginStateSchema>;
