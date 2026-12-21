import {
  InMemoryModelsStore,
  type Api,
  type AssistantMessage,
  type Credential,
  type CredentialStore,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  createExtensionRuntime,
  ModelRuntime,
  type ToolDefinition,
  type ResourceLoader,
  type loadSkillsFromDir,
} from "@earendil-works/pi-coding-agent";

// One counter per agent session, including explicit submissions and recovery
// prompts. Reserve the slot synchronously, before any asynchronous side effect.
export function limitTools(
  tools: ToolDefinition[],
  maximum: number,
  abort: () => Promise<void>,
) {
  let calls = 0;
  let exceeded = false;
  const limited: ToolDefinition[] = tools.map((tool) => ({
    ...tool,
    async execute(id, params, signal, onUpdate, context) {
      signal?.throwIfAborted();
      if (maximum > 0 && ++calls > maximum) {
        if (!exceeded) {
          exceeded = true;
          // Waiting on abort here would wait for this running tool itself.
          void abort().catch(() => {
            /* The failure below remains authoritative. */
          });
        }
        throw new Error("tool-limit");
      }
      return tool.execute(id, params, signal, onUpdate, context);
    },
  }));
  return {
    tools: limited,
    check() {
      if (exceeded) throw new Error("tool-limit");
    },
  };
}

export function createInMemoryCredentials(
  provider: string,
  credential?: Credential,
) {
  const credentialMap = new Map<string, Credential>();
  if (credential) credentialMap.set(provider, credential);
  const credentials: CredentialStore = {
    async read(id) {
      return credentialMap.get(id);
    },
    async list() {
      return [];
    },
    async modify(id, fn) {
      const value = await fn(credentialMap.get(id));
      if (value) credentialMap.set(id, value);
      else credentialMap.delete(id);
      return value;
    },
    async delete(id) {
      credentialMap.delete(id);
    },
  };
  return { credentialMap, credentials };
}

export function createStaticResourceLoader(
  skills: ReturnType<typeof loadSkillsFromDir>,
  systemPrompt: string,
): ResourceLoader {
  return {
    getExtensions: () => ({
      extensions: [],
      errors: [],
      runtime: createExtensionRuntime(),
    }),
    getSkills: () => skills,
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}

export function createSyntheticModelEntry(
  id: string,
  name: string,
  maxTokens = 8192,
) {
  return {
    id,
    name,
    reasoning: false,
    input: ["text" as const],
    contextWindow: 128_000,
    maxTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

export async function createTurnModelRuntime(params: {
  provider: string;
  model: string;
  apiKey: string;
  baseUrl?: string;
  credential?: Credential;
  credentials: CredentialStore;
  maxTokens?: number;
  loadFixtureStream: () => Promise<
    (
      model: Model<Api>,
      context: TranscriptContext,
      options?: SimpleStreamOptions,
    ) => ReturnType<
      typeof import("@earendil-works/pi-ai").createAssistantMessageEventStream
    >
  >;
}) {
  const modelRuntime = await ModelRuntime.create({
    credentials: params.credentials,
    modelsStore: new InMemoryModelsStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  if (params.provider === "fixture") {
    if (process.env.FORGIA_PI_FIXTURE !== "1")
      throw new Error("fixture-disabled");
    const streamSimple = await params.loadFixtureStream();
    modelRuntime.registerProvider("fixture", {
      api: "openai-completions",
      baseUrl: "https://fixture.invalid",
      apiKey: "fixture-only",
      streamSimple,
      models: [
        createSyntheticModelEntry("fixture", "Fixture", params.maxTokens),
      ],
    });
  } else if (params.provider === "openai-compatible") {
    if (!params.baseUrl) throw new Error("base-url-required");
    modelRuntime.registerProvider("openai-compatible", {
      api: "openai-completions",
      baseUrl: params.baseUrl,
      apiKey: params.apiKey || "ollama",
      models: [
        createSyntheticModelEntry(params.model, params.model, params.maxTokens),
      ],
    });
  } else if (!params.credential) {
    if (!params.apiKey) throw new Error("credential-required");
    await modelRuntime.setRuntimeApiKey(params.provider, params.apiKey);
  }
  const model = modelRuntime.getModel(params.provider, params.model);
  if (!model) throw new Error("model-not-supported");
  return { modelRuntime, model };
}

export async function readBoundedStdinLine(maxBytes: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    process.stdin.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("input-limit"));
        process.stdin.pause();
        return;
      }
      const end = chunk.indexOf(10);
      chunks.push(end < 0 ? chunk : chunk.subarray(0, end));
      if (end >= 0) {
        process.stdin.pause();
        resolve(Buffer.concat(chunks).toString("utf8"));
      }
    });
    process.stdin.once("end", () => reject(new Error("input-empty")));
    process.stdin.once("error", reject);
  });
}

export async function runWorkerEntrypoint<TInput, TOutput>(params: {
  readInput: () => Promise<TInput>;
  run: (input: TInput) => Promise<TOutput>;
  formatFailure: (error: unknown, input?: TInput) => unknown;
}): Promise<void> {
  let input: TInput | undefined;
  try {
    input = await params.readInput();
    const result = await params.run(input);
    process.stdout.write(JSON.stringify({ result }) + "\n", () =>
      process.exit(0),
    );
  } catch (error) {
    process.stdout.write(
      JSON.stringify({ failure: params.formatFailure(error, input) }) + "\n",
      () => process.exit(1),
    );
  }
}

export function readSessionKeyConfig(): {
  keyId: string;
  previousKeys: Record<string, string>;
} {
  const keyIdRe = /^[a-zA-Z0-9_-]{1,32}$/;
  const keyId = process.env.FORGIA_SESSION_KEY_ID?.trim() || "k1";
  if (!keyIdRe.test(keyId)) throw new Error("session-key-id-invalid");
  const previousKeys: Record<string, string> = {};
  const raw = process.env.FORGIA_SESSION_PREVIOUS_KEYS?.trim();
  if (raw) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("session-previous-keys-invalid");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("session-previous-keys-invalid");
    for (const [id, secret] of Object.entries(parsed)) {
      if (
        !keyIdRe.test(id) ||
        id === keyId ||
        typeof secret !== "string" ||
        secret.length < 32
      ) {
        throw new Error("session-previous-keys-invalid");
      }
      previousKeys[id] = secret;
    }
  }
  return { keyId, previousKeys };
}

export async function persistSessionBuffer(params: {
  tempFile: string;
  sessionFile: string;
  secret: string | undefined;
  sessionKey: string;
  sessionEpoch: number;
  keyId: string;
  validateJsonHeader?: boolean;
}): Promise<void> {
  const { readFile } = await import("node:fs/promises");
  const { writeEncryptedSessionFile } = await import("./session-files.ts");
  const updated = await readFile(params.tempFile).catch(() => null);
  if (!updated || updated.length === 0) return;
  if (params.validateJsonHeader) {
    const firstNewline = updated.indexOf(10);
    const firstLine = (
      firstNewline === -1 ? updated : updated.subarray(0, firstNewline)
    )
      .toString("utf8")
      .trim();
    try {
      const parsed: unknown = JSON.parse(firstLine);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      )
        return;
    } catch {
      return;
    }
  }
  await writeEncryptedSessionFile(
    params.sessionFile,
    updated,
    params.secret,
    params.sessionKey,
    params.sessionEpoch,
    params.keyId,
  );
}

export function createSessionSecretReader(): string | undefined {
  return (
    process.env.FORGIA_SESSION_ENCRYPTION_KEY ||
    process.env.BETTER_AUTH_SECRET ||
    undefined
  );
}

export async function openEncryptedSessionManager(params: {
  sessionKey: string;
  sessionEpoch: number;
  fileName: string;
  tempPrefix: string;
  workspaceCwd: string;
  validateJsonHeader?: boolean;
}) {
  const { mkdir, mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const { readDecryptedSessionFile } = await import("./session-files.ts");

  const sessionsRoot = process.env.FORGIA_SESSIONS_DIR;
  if (!sessionsRoot || !params.sessionKey) {
    return {
      sessionManager: SessionManager.inMemory(params.workspaceCwd),
      persistAndCleanup: async () => {},
    };
  }
  const sessionDir = join(sessionsRoot, params.sessionKey);
  const sessionFile = join(sessionDir, params.fileName);
  await mkdir(sessionDir, { recursive: true, mode: 0o700 });
  const secret = createSessionSecretReader();
  const keyOptions = readSessionKeyConfig();
  const tempDir = await mkdtemp(join(tmpdir(), params.tempPrefix));
  const tempFile = join(tempDir, params.fileName);
  const existing = await readDecryptedSessionFile(
    sessionFile,
    secret,
    params.sessionKey,
    params.sessionEpoch,
    keyOptions,
  );
  if (existing) await writeFile(tempFile, existing, { mode: 0o600 });
  const sessionManager = SessionManager.open(
    tempFile,
    tempDir,
    params.workspaceCwd,
  );
  return {
    sessionManager,
    persistAndCleanup: async (persist = true) => {
      try {
        if (!persist) return;
        await persistSessionBuffer({
          tempFile,
          sessionFile,
          secret,
          sessionKey: params.sessionKey,
          sessionEpoch: params.sessionEpoch,
          keyId: keyOptions.keyId,
          validateJsonHeader: params.validateJsonHeader,
        });
      } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(
          () => undefined,
        );
      }
    },
  };
}

export function createFixtureAssistantMessage(
  model: Model<Api>,
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"],
  tokens = { input: 1, output: 1 },
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    stopReason,
    timestamp: Date.now(),
    usage: {
      input: tokens.input,
      output: tokens.output,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: tokens.input + tokens.output,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}
