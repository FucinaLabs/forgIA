let cached: ReturnType<typeof readConfig> | undefined;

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
