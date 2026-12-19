import { createDecipheriv, createHash } from "node:crypto";
import { getDatabase } from "./database";
import { getConfig } from "./config";
import {
  candidateSecretsForPurpose,
  decryptValue,
  encryptValue,
  parseEnvelopeHeader,
} from "./encryption";

const legacySmtpKey = (secret: string) =>
  createHash("sha256").update("forgia:smtp:v1\0").update(secret).digest();

// Unified write format: FGK1 envelope via server/lib/encryption.ts.
export function encryptSmtp(password: string, scope: string) {
  return encryptValue(password, "smtp", scope);
}

// Reads both unified FGK1 envelopes and legacy [nonce(12) | tag(16) | ciphertext] rows.
export function decryptSmtp(content: Buffer, scope: string) {
  let fgkError: unknown;
  if (parseEnvelopeHeader(content).version === "fgk1") {
    try {
      return decryptValue(content, "smtp", scope);
    } catch (error) {
      fgkError = error;
    }
  }
  let lastError: unknown;
  for (const secret of candidateSecretsForPurpose("smtp")) {
    try {
      const cipher = createDecipheriv(
        "aes-256-gcm",
        legacySmtpKey(secret),
        content.subarray(0, 12),
      );
      cipher.setAAD(Buffer.from(scope));
      cipher.setAuthTag(content.subarray(12, 28));
      return Buffer.concat([
        cipher.update(content.subarray(28)),
        cipher.final(),
      ]).toString("utf8");
    } catch (error) {
      lastError = error;
    }
  }
  throw fgkError ?? lastError ?? new Error("Unable to decrypt SMTP password");
}
export async function getEffectiveSmtp() {
  const row = (
    await getDatabase().query(
      "SELECT *,current_setting('forgia.organization_id',true) AS scope FROM forgia_smtp_settings WHERE id=1",
    )
  ).rows[0];
  if (!row?.enabled) return getConfig().smtp;
  return {
    host: row.host,
    port: row.port,
    secure: row.secure,
    user: row.username,
    from: row.sender,
    password: row.password_encrypted
      ? decryptSmtp(row.password_encrypted, row.scope || "")
      : undefined,
  };
}
