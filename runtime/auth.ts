import { randomUUID } from "node:crypto";
import { readBoundedText } from "./url-safety.ts";
import {
  InMemoryModelsStore,
  type Credential,
  type CredentialStore,
  type AuthPrompt,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import {
  aiModelsSchema,
  aiCatalogLimits,
  subscriptionProviderSchema,
  oauthCredentialSchema,
  type AiLoginState,
} from "../shared/schemas/ai.ts";

export async function memoryRuntime(
  provider?: string,
  credential?: Credential,
) {
  let value = credential;
  let queue = Promise.resolve();
  const credentials: CredentialStore = {
    async read(id) {
      return id === provider ? value : undefined;
    },
    async list() {
      return value && provider
        ? [{ providerId: provider, type: value.type }]
        : [];
    },
    async modify(id, fn) {
      if (id !== provider) throw new Error("provider-mismatch");
      const operation = queue.then(async () => {
        const next = await fn(value);
        if (next) value = next;
        return value;
      });
      queue = operation.then(
        () => {},
        () => {},
      );
      return operation;
    },
    async delete() {
      value = undefined;
    },
  };
  const runtime = await ModelRuntime.create({
    credentials,
    modelsStore: new InMemoryModelsStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  return { runtime, credential: () => value };
}

// Budget the serialized UTF-8 envelope, including credentials for OAuth.
// Count each complete entry only once, without cutting multi-byte IDs.
function boundedCatalog(
  entries: z.infer<typeof aiModelsSchema>,
  extra?: object,
) {
  let remaining =
    aiCatalogLimits.responseBytes -
    Buffer.byteLength(JSON.stringify({ ...extra, models: [] }));
  const models: z.infer<typeof aiModelsSchema> = [];
  for (const entry of entries) {
    remaining -=
      Buffer.byteLength(JSON.stringify(entry)) + (models.length ? 1 : 0);
    if (remaining < 0) break;
    models.push(entry);
    if (models.length === aiCatalogLimits.models) break;
  }
  return models;
}

function modelId(item: unknown, allowName: boolean) {
  if (!item || typeof item !== "object") return;
  if ("id" in item && typeof item.id === "string") return item.id;
  if (allowName && "name" in item && typeof item.name === "string")
    return item.name;
}

function parseCompatibleModels(raw: unknown) {
  if (!raw || typeof raw !== "object") return [];
  const data: unknown[] | undefined =
    "data" in raw && Array.isArray(raw.data) ? raw.data : undefined;
  const entries: unknown[] =
    data ?? ("models" in raw && Array.isArray(raw.models) ? raw.models : []);
  const models: z.infer<typeof aiModelsSchema> = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const id = modelId(entry, !data);
    if (!id?.trim() || seen.has(id)) continue;
    const parsed = aiModelsSchema.element.safeParse({ id, name: id });
    if (!parsed.success) continue;
    seen.add(id);
    models.push(parsed.data);
    if (models.length === aiCatalogLimits.models) break;
  }
  return models;
}

async function compatibleModels(baseUrl: string | undefined, apiKey: string) {
  if (!baseUrl) return [];
  try {
    const response = await fetch(`${baseUrl}/models`, {
      redirect: "error",
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return [];
    }
    const text = await readBoundedText(response, 1024 * 1024);
    return text ? parseCompatibleModels(JSON.parse(text)) : [];
  } catch {
    // Discovery is optional on compatible endpoints with manual model IDs.
    return [];
  }
}

interface Login {
  provider: string;
  controller: AbortController;
  state: AiLoginState;
  credential?: Credential;
  models?: { id: string; name: string }[];
  answer?: (value: string) => void;
  timer: ReturnType<typeof setTimeout>;
}
export function createAuthService(build = memoryRuntime) {
  const logins = new Map<string, Login>();
  function remove(id: string) {
    const login = logins.get(id);
    if (login) {
      clearTimeout(login.timer);
      login.controller.abort();
      logins.delete(id);
    }
  }
  function stopLogins() {
    for (const id of logins.keys()) remove(id);
  }
  async function authRequest(raw: unknown) {
    const input = z
      .discriminatedUnion("action", [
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
          action: z.literal("resolve"),
          provider: subscriptionProviderSchema,
          credential: oauthCredentialSchema,
        }),
        z.strictObject({
          action: z.literal("models"),
          provider: z.enum([
            "openai",
            "google",
            "opencode",
            "openai-compatible",
          ]),
          apiKey: z.string().max(4096),
          baseUrl: z.string().max(512).optional(),
        }),
      ])
      .parse(raw);
    if (input.action === "models") {
      if (input.provider === "openai-compatible")
        return {
          models: boundedCatalog(
            await compatibleModels(input.baseUrl, input.apiKey),
          ),
        };
      const { runtime } = await build(input.provider);
      await runtime.setRuntimeApiKey(input.provider, input.apiKey);
      await runtime.refresh({
        allowNetwork: true,
        providers: [input.provider],
        signal: AbortSignal.timeout(15000),
      });
      const available = (
        await runtime.getAvailable(input.provider, {
          signal: AbortSignal.timeout(15000),
        })
      ).map(({ id, name, input: modelInput }) => ({
        id,
        name,
        supportsImages:
          Array.isArray(modelInput) && modelInput.includes("image"),
      }));
      return { models: aiModelsSchema.parse(boundedCatalog(available)) };
    }
    if (input.action === "resolve") {
      const context = await build(input.provider, input.credential);
      await context.runtime.getAuth(input.provider, {
        signal: AbortSignal.timeout(20000),
        minOAuthValidityMs: 10 * 60 * 1000,
      });
      await context.runtime.settleCredentialWrites();
      return { credential: oauthCredentialSchema.parse(context.credential()) };
    }
    if (input.action === "start") {
      if (logins.size >= 10) throw new Error("login-capacity");
      const id = randomUUID(),
        controller = new AbortController();
      const login: Login = {
        provider: input.provider,
        controller,
        state: { id, state: "pending" },
        timer: setTimeout(() => remove(id), 10 * 60 * 1000),
      };
      logins.set(id, login);
      void (async () => {
        try {
          const context = await build(input.provider);
          const { runtime } = context;
          const credential = await runtime.login(
            input.provider,
            "oauth",
            {
              signal: controller.signal,
              prompt: async (prompt: AuthPrompt) => {
                // Headless server: use the provider's device flow when offered.
                if (
                  input.provider === "openai-codex" &&
                  prompt.type === "select" &&
                  prompt.options.some((o) => o.id === "device_code")
                )
                  return "device_code";
                if (
                  input.provider === "anthropic" &&
                  prompt.type === "select" &&
                  prompt.options.some((o) => o.id === "copy_code")
                )
                  return "copy_code";
                const step = randomUUID();
                login.state.prompt = {
                  id: step,
                  type: prompt.type,
                  message: prompt.message,
                  ...(prompt.type === "select"
                    ? {
                        options: prompt.options.map(({ id, label }) => ({
                          id,
                          label,
                        })),
                      }
                    : {}),
                };
                return new Promise<string>((resolve, reject) => {
                  const abort = () => {
                    if (login.state.prompt?.id === step)
                      delete login.state.prompt;
                    reject(new Error("login-aborted"));
                  };
                  controller.signal.addEventListener("abort", abort, {
                    once: true,
                  });
                  prompt.signal?.addEventListener("abort", abort, {
                    once: true,
                  });
                  login.answer = (value) => {
                    controller.signal.removeEventListener("abort", abort);
                    prompt.signal?.removeEventListener("abort", abort);
                    delete login.state.prompt;
                    delete login.answer;
                    resolve(value);
                  };
                });
              },
              notify(event) {
                if (event.type === "auth_url") {
                  login.state.url = event.url;
                  login.state.message = event.instructions;
                }
                if (event.type === "device_code") {
                  login.state.url = event.verificationUri;
                  login.state.code = event.userCode;
                }
              },
            },
            { agentName: "forgia" },
          );
          if (controller.signal.aborted) return;
          await runtime.refresh({
            allowNetwork: true,
            providers: [input.provider],
            signal: controller.signal,
          });
          const available = (
            await runtime.getAvailable(input.provider, {
              signal: controller.signal,
            })
          ).map(({ id, name, input: modelInput }) => ({
            id,
            name,
            supportsImages:
              Array.isArray(modelInput) && modelInput.includes("image"),
          }));
          await runtime.settleCredentialWrites();
          login.credential = context.credential() || credential;
          login.state = { id, state: "complete" };
          login.models = boundedCatalog(available, {
            ...login.state,
            credential: login.credential,
          });
        } catch {
          if (!controller.signal.aborted) login.state = { id, state: "failed" };
        }
      })();
      return login.state;
    }
    if (input.action === "cancel") {
      remove(input.id);
      return { ok: true };
    }
    const login = logins.get(input.id);
    if (!login) throw new Error("login-expired");
    if (input.action === "answer") {
      if (login.state.prompt?.id !== input.step || !login.answer)
        throw new Error("login-step-changed");
      if (
        login.state.prompt.options &&
        !login.state.prompt.options.some((o) => o.id === input.answer)
      )
        throw new Error("login-option-invalid");
      login.answer(input.answer);
    }
    // Credential is returned only over the authenticated server-to-server channel.
    return {
      ...login.state,
      ...(login.state.state === "complete"
        ? { credential: login.credential, models: login.models }
        : {}),
    };
  }

  return { request: authRequest, stop: stopLogins };
}
