import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  createHmac,
} from "node:crypto";
import { getConfig } from "./config";
const key = (purpose: string) =>
  createHash("sha256")
    .update(`forgia:${purpose}:v1\0`)
    .update(getConfig().secret)
    .digest();
export function encryptBytes(value: Buffer, purpose: string, scope: string) {
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(purpose), nonce);
  cipher.setAAD(Buffer.from(scope));
  return Buffer.concat([
    nonce,
    cipher.update(value),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}
export function decryptBytes(value: Buffer, purpose: string, scope: string) {
  const cipher = createDecipheriv(
    "aes-256-gcm",
    key(purpose),
    value.subarray(0, 12),
  );
  cipher.setAAD(Buffer.from(scope));
  cipher.setAuthTag(value.subarray(-16));
  return Buffer.concat([
    cipher.update(value.subarray(12, -16)),
    cipher.final(),
  ]);
}
export function encryptValue(value: string, purpose: string, scope: string) {
  return encryptBytes(Buffer.from(value, "utf8"), purpose, scope);
}
export function decryptValue(value: Buffer, purpose: string, scope: string) {
  return decryptBytes(value, purpose, scope).toString("utf8");
}
export const repositoryIdentity = (value: string) =>
  createHmac("sha256", key("repository-identity")).update(value).digest("hex");

export function decryptKnowledgeContent(
  aad: string,
  row: { content: string | null; contentEncrypted: Buffer | null },
): string {
  if (row.contentEncrypted)
    return decryptValue(row.contentEncrypted, "knowledge-content", aad);
  return row.content ?? "";
}

export function encryptKnowledgeContent(aad: string, content: string): Buffer {
  return encryptValue(content, "knowledge-content", aad);
}
