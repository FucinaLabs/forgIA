import { z } from "zod";
export const subscriptionProviderSchema = z.enum([
  "openai-codex",
  "anthropic",
  "github-copilot",
]);
export type SubscriptionProvider = z.infer<typeof subscriptionProviderSchema>;
const apiKeyProviderSchema = z.enum([
  "openai",
  "google",
  "opencode",
  "openai-compatible",
]);
export type ApiKeyProvider = z.infer<typeof apiKeyProviderSchema>;
export const aiProviderSchema = z.enum([
  "openai-codex",
  "anthropic",
  "github-copilot",
  "openai",
  "google",
  "opencode",
  "openai-compatible",
]);
export type AiProvider = z.infer<typeof aiProviderSchema>;

export const subscriptionLabels: Record<SubscriptionProvider, string> = {
  "openai-codex": "ChatGPT",
  anthropic: "Claude",
  "github-copilot": "GitHub Copilot",
};
export const aiLabels: Record<AiProvider, string> = {
  ...subscriptionLabels,
  openai: "OpenAI",
  google: "Gemini",
  opencode: "OpenCode",
  "openai-compatible": "OpenAI-compatible / Ollama",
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
export const aiCatalogLimits = {
  models: 500,
  responseBytes: 96 * 1024,
} as const;
export const aiModelsSchema = z
  .array(aiModelSchema)
  .max(aiCatalogLimits.models);
// A replacement connection can start at the same revision as its predecessor.
const connectionVersion = {
  provider: aiProviderSchema,
  instanceId: z.uuid(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
};
export const aiSelectionSchema = z.strictObject({
  ...connectionVersion,
  model: z.string().min(1).max(200),
});
export type AiSelection = z.infer<typeof aiSelectionSchema>;
export interface AiConnection extends AiSelection {
  baseUrl?: string;
  models: z.infer<typeof aiModelsSchema>;
  isDefault: boolean;
}

// Keep discovery and selection distinct. An empty catalog still allows
// editing a manual ID in settings. Only the saved ID can be used in a job.
export function selectableAiModels(
  connection: Pick<AiConnection, "provider" | "model" | "models">,
): AiConnection["models"] {
  const { provider, model, models } = connection;
  if (provider === "openai-compatible" && !models.length && model.trim())
    return [{ id: model, name: model }];
  return models;
}

export function aiModelChoices(accounts: AiConnection[]) {
  return accounts.flatMap((account) => {
    const { provider, instanceId, revision } = account;
    return selectableAiModels(account).map((model) => {
      const ai = { provider, instanceId, revision, model: model.id };
      return {
        label: `${aiLabels[provider]} · ${model.name}`,
        value: JSON.stringify(ai),
        supportsImages: model.supportsImages !== false,
        ai,
      };
    });
  });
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
    action: z.literal("connectKey"),
    provider: apiKeyProviderSchema,
    apiKey: z.string().max(4096),
    baseUrl: z.string().max(512).optional(),
  }),
  z.strictObject({
    action: z.literal("configure"),
    ...connectionVersion,
    model: z.string().min(1).max(200),
    baseUrl: z.string().max(512).optional(),
    isDefault: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("disconnect"),
    ...connectionVersion,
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
