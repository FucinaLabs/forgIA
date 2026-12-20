import { aiExclusionRulesSchema } from "../../shared/schemas/ai-exclusions";
let cached: ReturnType<typeof readConfig> | undefined;

function installationExclusions(): string[] {
  try {
    return aiExclusionRulesSchema.parse(
      JSON.parse(process.env.FORGIA_AI_EXCLUDE_PATHS || "[]"),
    );
  } catch {
    throw new Error(
      "FORGIA_AI_EXCLUDE_PATHS deve essere un array JSON di regole di esclusione valide.",
    );
  }
}

const KEY_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;

function readOptionalSecret(name: string): string | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;
  if (value.length < 32) {
    throw new Error(`${name} deve contenere almeno 32 caratteri.`);
  }
  return value;
}

function readKeyId(name: string, fallback = "k1"): string {
  const value = process.env[name]?.trim() || fallback;
  if (!KEY_ID_RE.test(value)) {
    throw new Error(
      `${name} deve contenere 1–32 caratteri tra lettere, cifre, '_' e '-'.`,
    );
  }
  return value;
}

function readPreviousKeys(
  name: string,
  activeKeyId?: string,
): Record<string, string> {
  const raw = process.env[name]?.trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${name} deve essere un oggetto JSON valido.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${name} deve essere un oggetto JSON { keyId: secret }.`);
  }
  const out: Record<string, string> = {};
  for (const [id, secret] of Object.entries(parsed)) {
    if (
      !KEY_ID_RE.test(id) ||
      typeof secret !== "string" ||
      secret.length < 32
    ) {
      throw new Error(
        `${name} contiene una chiave non valida per "${id}" (minimo 32 caratteri).`,
      );
    }
    if (activeKeyId && id === activeKeyId) {
      throw new Error(
        `${name} non può contenere la chiave attiva "${activeKeyId}".`,
      );
    }
    out[id] = secret;
  }
  return out;
}

function readBoundedInt(
  name: string,
  fallback: number,
  min: number,
  max: number,
) {
  const raw = process.env[name]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`${name} deve essere un intero tra ${min} e ${max}.`);
  return value;
}

function patchCheckMode(): "off" | "report" | "required" {
  const mode = process.env.FORGIA_IMPL_PATCH_CHECK?.trim() || "report";
  if (mode === "off" || mode === "report" || mode === "required") return mode;
  throw new Error(
    "FORGIA_IMPL_PATCH_CHECK deve essere off, report o required.",
  );
}

function readConfig() {
  const url = new URL(process.env.FORGIA_URL || "http://localhost:3000");
  const secret = process.env.BETTER_AUTH_SECRET || "";
  const bootstrapToken = process.env.FORGIA_BOOTSTRAP_TOKEN || "";
  if (
    !process.env.DATABASE_URL ||
    secret.length < 32 ||
    bootstrapToken.length < 32
  ) {
    throw new Error(
      "Configurare DATABASE_URL, BETTER_AUTH_SECRET e FORGIA_BOOTSTRAP_TOKEN (almeno 32 caratteri).",
    );
  }
  if (
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(
      "FORGIA_URL deve contenere soltanto protocollo, dominio e porta.",
    );
  }
  if (
    process.env.NODE_ENV === "production" &&
    url.protocol !== "https:" &&
    !["localhost", "127.0.0.1"].includes(url.hostname)
  ) {
    throw new Error("FORGIA_URL richiede HTTPS in produzione.");
  }
  const encryptionMaster = readOptionalSecret("FORGIA_ENCRYPTION_KEY");
  const dbCredentialsKey = readOptionalSecret("FORGIA_DB_CREDENTIALS_KEY");
  const repositoryHmacKey = readOptionalSecret("FORGIA_REPOSITORY_HMAC_KEY");
  const smtpKey = readOptionalSecret("FORGIA_SMTP_KEY");
  const knowledgeKey = readOptionalSecret("FORGIA_KNOWLEDGE_KEY");
  const filesKey = readOptionalSecret("FORGIA_FILES_KEY");
  const diagnosticsKey = readOptionalSecret("FORGIA_DIAGNOSTICS_KEY");
  const encryptionKeyId = readKeyId("FORGIA_ENCRYPTION_KEY_ID", "k1");
  const previousKeys = readPreviousKeys(
    "FORGIA_ENCRYPTION_KEYS",
    encryptionKeyId,
  );
  return {
    url: url.origin,
    secret,
    bootstrapToken,
    databaseUrl: process.env.DATABASE_URL!,
    encryption: {
      activeKeyId: encryptionKeyId,
      masterKey: encryptionMaster ?? secret,
      authSecret: secret,
      dbCredentialsKey: dbCredentialsKey ?? encryptionMaster ?? secret,
      repositoryHmacKey:
        repositoryHmacKey ?? dbCredentialsKey ?? encryptionMaster ?? secret,
      smtpKey: smtpKey ?? encryptionMaster ?? secret,
      knowledgeKey: knowledgeKey ?? encryptionMaster ?? secret,
      filesKey: filesKey ?? encryptionMaster ?? secret,
      diagnosticsKey: diagnosticsKey ?? encryptionMaster ?? secret,
      previousKeys,
    },
    trustProxy: process.env.FORGIA_TRUST_PROXY === "true",
    diagnosticsEnabled: process.env.FORGIA_DIAGNOSTICS_ENABLED !== "false",
    piCoordinatorUrl: process.env.FORGIA_PI_COORDINATOR_URL,
    piTokenFile: process.env.FORGIA_PI_TOKEN_FILE,
    reposDir: process.env.FORGIA_REPOS_DIR || "/var/lib/forgia/repos",
    filesDir: process.env.FORGIA_FILES_DIR || "/var/lib/forgia/files",
    aiExclusions: installationExclusions(),
    piTimeoutMs: readBoundedInt("FORGIA_PI_TIMEOUT_MS", 180000, 1000, 600000),
    piQueueTimeoutMs: readBoundedInt(
      "FORGIA_AI_QUEUE_TIMEOUT_MS",
      20000,
      500,
      120000,
    ),
    implementation: {
      coordinatorUrl: process.env.FORGIA_IMPL_COORDINATOR_URL,
      stepsDir:
        process.env.FORGIA_IMPL_STEPS_DIR ||
        (process.env.FORGIA_IMPL_WORKSPACES_DIR
          ? process.env.FORGIA_IMPL_WORKSPACES_DIR + "-steps"
          : "/var/lib/forgia/impl-steps"),
      workspacesDir:
        process.env.FORGIA_IMPL_WORKSPACES_DIR ||
        "/var/lib/forgia/impl-workspaces",
      workers: readBoundedInt("FORGIA_IMPL_WORKERS", 1, 1, 32),
      patchCheck: patchCheckMode(),
      maxConcurrentPerOrg: readBoundedInt(
        "FORGIA_IMPL_MAX_CONCURRENT_PER_ORG",
        2,
        1,
        32,
      ),
      maxConcurrentPerUser: readBoundedInt(
        "FORGIA_IMPL_MAX_CONCURRENT_PER_USER",
        1,
        1,
        16,
      ),
      maxConcurrentPerProject: readBoundedInt(
        "FORGIA_IMPL_MAX_CONCURRENT_PER_PROJECT",
        32,
        1,
        32,
      ),
      maxOutstanding: readBoundedInt(
        "FORGIA_IMPL_MAX_OUTSTANDING",
        256,
        1,
        100000,
      ),
      maxOutstandingPerOrg: readBoundedInt(
        "FORGIA_IMPL_MAX_OUTSTANDING_PER_ORG",
        64,
        1,
        100000,
      ),
      maxOutstandingPerProject: readBoundedInt(
        "FORGIA_IMPL_MAX_OUTSTANDING_PER_PROJECT",
        32,
        1,
        100000,
      ),
      maxOutstandingPerUser: readBoundedInt(
        "FORGIA_IMPL_MAX_OUTSTANDING_PER_USER",
        16,
        1,
        100000,
      ),
      maxCopyMb: readBoundedInt("FORGIA_IMPL_MAX_COPY_MB", 2048, 1, 1048576),
      maxCopyEntries: readBoundedInt(
        "FORGIA_IMPL_MAX_COPY_ENTRIES",
        250000,
        1,
        10000000,
      ),
      maxCopyDepth: readBoundedInt("FORGIA_IMPL_MAX_COPY_DEPTH", 64, 1, 128),
      defaultTimeoutMs: readBoundedInt(
        "FORGIA_IMPL_DEFAULT_TIMEOUT_MS",
        3600000,
        60000,
        28800000,
      ),
      stepTimeoutMs: readBoundedInt(
        "FORGIA_IMPL_STEP_TIMEOUT_MS",
        900000,
        15000,
        7200000,
      ),
      maxReviewCycles: readBoundedInt(
        "FORGIA_IMPL_MAX_REVIEW_CYCLES",
        3,
        1,
        20,
      ),
      workspaceRetentionDays: readBoundedInt(
        "FORGIA_IMPL_WORKSPACE_RETENTION_DAYS",
        0,
        0,
        3650,
      ),
      artifactPushedDays: readBoundedInt(
        "FORGIA_IMPL_ARTIFACT_PUSHED_DAYS",
        0,
        0,
        3650,
      ),
      artifactUnpushedDays: readBoundedInt(
        "FORGIA_IMPL_ARTIFACT_UNPUSHED_DAYS",
        0,
        0,
        3650,
      ),
      maxToolCalls: readBoundedInt("FORGIA_IMPL_MAX_TOOL_CALLS", 150, 0, 1000),
      schedulerEnabled: process.env.FORGIA_IMPL_SCHEDULER_ENABLED !== "false",
    },
    smtp: {
      host: process.env.SMTP_HOST,
      port: readBoundedInt("SMTP_PORT", 587, 1, 65535),
      secure: process.env.SMTP_SECURE === "true",
      user: process.env.SMTP_USER,
      password: process.env.SMTP_PASSWORD,
      from: process.env.SMTP_FROM,
    },
  };
}

export function getConfig() {
  return (cached ??= readConfig());
}
