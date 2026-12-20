import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:3000" },
    "trust-proxy": { type: "boolean", default: false },
  },
});
const url = new URL(values.url);
if (
  url.pathname !== "/" ||
  url.search ||
  url.hash ||
  url.username ||
  url.password
)
  throw new Error("Specificare solo protocollo, dominio e porta.");
try {
  await readFile(".env");
  console.log(".env già presente: nessuna credenziale modificata.");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  const password = randomBytes(32).toString("hex");
  const secret = randomBytes(48).toString("base64url");
  const piToken = randomBytes(32).toString("hex");
  const bootstrap = randomBytes(32).toString("base64url");
  const appPassword = randomBytes(32).toString("hex");
  const content = `FORGIA_URL=${url.origin}\nFORGIA_TRUST_PROXY=${values["trust-proxy"]}\nFORGIA_DB_PASSWORD=${password}\nFORGIA_DB_APP_PASSWORD=${appPassword}\nFORGIA_DB_MIGRATOR_PASSWORD=${randomBytes(32).toString("hex")}\nFORGIA_DB_SCHEDULER_PASSWORD=${randomBytes(32).toString("hex")}\nBETTER_AUTH_SECRET=${secret}\nFORGIA_BOOTSTRAP_TOKEN=${bootstrap}\nFORGIA_PI_TOKEN=${piToken}\nFORGIA_AI_WORKERS=2\nDATABASE_URL=postgresql://forgia_app:${appPassword}@127.0.0.1:54329/forgia\n`;
  await writeFile(".env", content, { mode: 0o600, flag: "wx" });
  await mkdir(".data", { recursive: true, mode: 0o700 });
  await writeFile(".data/bootstrap-token.txt", bootstrap + "\n", {
    mode: 0o600,
    flag: "wx",
  });
  console.log(
    "Configurazione creata in .env. Codice iniziale in .data/bootstrap-token.txt (non versionati).",
  );
}
