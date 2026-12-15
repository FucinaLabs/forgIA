import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { getDatabase } from "./database";
import { getConfig } from "./config";
const key = () =>
  createHash("sha256")
    .update("forgia:smtp:v1\0")
    .update(getConfig().secret)
    .digest();
export function encryptSmtp(password: string, scope: string) {
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(), nonce);
  cipher.setAAD(Buffer.from(scope));
  const content = Buffer.concat([
    cipher.update(password, "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, cipher.getAuthTag(), content]);
}
function decryptSmtp(content: Buffer, scope: string) {
  const cipher = createDecipheriv(
    "aes-256-gcm",
    key(),
    content.subarray(0, 12),
  );
  cipher.setAAD(Buffer.from(scope));
  cipher.setAuthTag(content.subarray(12, 28));
  return Buffer.concat([
    cipher.update(content.subarray(28)),
    cipher.final(),
  ]).toString("utf8");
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
