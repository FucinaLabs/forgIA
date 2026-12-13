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
export function encryptValue(value: string, purpose: string, scope: string) {
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(purpose), nonce);
  cipher.setAAD(Buffer.from(scope));
  return Buffer.concat([
    nonce,
    cipher.update(value, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}
export function decryptValue(value: Buffer, purpose: string, scope: string) {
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
  ]).toString("utf8");
}
export const repositoryIdentity = (value: string) =>
  createHmac("sha256", key("repository-identity")).update(value).digest("hex");
