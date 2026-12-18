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
  return {
    url: url.origin,
    secret,
    bootstrapToken,
    databaseUrl: process.env.DATABASE_URL!,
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
    smtp: {
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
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
