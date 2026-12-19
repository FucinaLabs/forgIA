import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { getConfig } from "./config";

const ENVELOPE_MAGIC = Buffer.from("FGK1", "ascii");
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

function activeSecretForPurpose(purpose: string): string {
  const { encryption } = getConfig();
  switch (purpose) {
    case "smtp":
      return encryption.smtpKey;
    case "knowledge-content":
      return encryption.knowledgeKey;
    case "resource-logo":
    case "interview-attachment":
      return encryption.filesKey;
    case "diagnostic":
      return encryption.diagnosticsKey;
    case "ticketing-key":
    case "ai-credential":
    case "git-url":
    case "git-token":
      return encryption.dbCredentialsKey;
    default:
      return encryption.masterKey;
  }
}

function legacyKey(purpose: string, secret: string): Buffer {
  return createHash("sha256")
    .update(`forgia:${purpose}:v1\0`)
    .update(secret)
    .digest();
}

function envelopeKey(purpose: string, keyId: string, secret: string): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      secret,
      "forgia-key-v2",
      `forgia:${purpose}:${keyId}`,
      32,
    ),
  );
}

function envelopeAad(purpose: string, keyId: string, scope: string): Buffer {
  return Buffer.from(`${purpose}:${keyId}:${scope}`, "utf8");
}

function uniqueSecrets(items: string[]): string[] {
  return [...new Set(items)];
}

export function candidateSecretsForPurpose(
  purpose: string,
  keyId?: string,
): string[] {
  const { encryption } = getConfig();
  const list: string[] = [];
  if (
    keyId &&
    keyId !== encryption.activeKeyId &&
    encryption.previousKeys[keyId]
  ) {
    list.push(encryption.previousKeys[keyId]!);
  }
  list.push(
    activeSecretForPurpose(purpose),
    encryption.masterKey,
    encryption.authSecret,
  );
  if (keyId && encryption.previousKeys[keyId]) {
    list.push(encryption.previousKeys[keyId]!);
  } else {
    list.push(...Object.values(encryption.previousKeys));
  }
  return uniqueSecrets(list);
}

export function parseEnvelopeHeader(value: Buffer): {
  version: "fgk1" | "legacy";
  keyId: string | null;
  offset: number;
} {
  if (
    value.length >= ENVELOPE_MAGIC.length + 2 + NONCE_BYTES + TAG_BYTES &&
    value.subarray(0, ENVELOPE_MAGIC.length).equals(ENVELOPE_MAGIC)
  ) {
    const keyIdLen = value[ENVELOPE_MAGIC.length]!;
    const keyIdStart = ENVELOPE_MAGIC.length + 1;
    const payloadStart = keyIdStart + keyIdLen;
    if (
      keyIdLen >= 1 &&
      keyIdLen <= 32 &&
      value.length >= payloadStart + NONCE_BYTES + TAG_BYTES
    ) {
      return {
        version: "fgk1",
        keyId: value.subarray(keyIdStart, payloadStart).toString("utf8"),
        offset: payloadStart,
      };
    }
  }
  return { version: "legacy", keyId: null, offset: 0 };
}

export function needsReencryption(value: Buffer): boolean {
  const header = parseEnvelopeHeader(value);
  return (
    header.version !== "fgk1" ||
    header.keyId !== getConfig().encryption.activeKeyId
  );
}

export function encryptBytes(value: Buffer, purpose: string, scope: string) {
  const keyId = getConfig().encryption.activeKeyId;
  const keyIdBytes = Buffer.from(keyId, "utf8");
  if (keyIdBytes.length < 1 || keyIdBytes.length > 32) {
    throw new Error("Invalid encryption keyId");
  }
  const secret = activeSecretForPurpose(purpose);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(
    "aes-256-gcm",
    envelopeKey(purpose, keyId, secret),
    nonce,
  );
  cipher.setAAD(envelopeAad(purpose, keyId, scope));
  return Buffer.concat([
    ENVELOPE_MAGIC,
    Buffer.from([keyIdBytes.length]),
    keyIdBytes,
    nonce,
    cipher.update(value),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

function decryptLegacyBytes(value: Buffer, purpose: string, scope: string) {
  let lastError: unknown;
  for (const secret of candidateSecretsForPurpose(purpose)) {
    try {
      const cipher = createDecipheriv(
        "aes-256-gcm",
        legacyKey(purpose, secret),
        value.subarray(0, NONCE_BYTES),
      );
      cipher.setAAD(Buffer.from(scope));
      cipher.setAuthTag(value.subarray(-TAG_BYTES));
      return Buffer.concat([
        cipher.update(value.subarray(NONCE_BYTES, -TAG_BYTES)),
        cipher.final(),
      ]);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("Unable to decrypt value");
}

export function decryptBytes(value: Buffer, purpose: string, scope: string) {
  const header = parseEnvelopeHeader(value);
  if (header.version !== "fgk1" || !header.keyId) {
    return decryptLegacyBytes(value, purpose, scope);
  }
  const body = value.subarray(header.offset);
  let lastError: unknown;
  for (const secret of candidateSecretsForPurpose(purpose, header.keyId)) {
    try {
      const cipher = createDecipheriv(
        "aes-256-gcm",
        envelopeKey(purpose, header.keyId, secret),
        body.subarray(0, NONCE_BYTES),
      );
      cipher.setAAD(envelopeAad(purpose, header.keyId, scope));
      cipher.setAuthTag(body.subarray(-TAG_BYTES));
      return Buffer.concat([
        cipher.update(body.subarray(NONCE_BYTES, -TAG_BYTES)),
        cipher.final(),
      ]);
    } catch (error) {
      lastError = error;
    }
  }
  // Fallback for the ~2^-35 case where a legacy random nonce starts with "FGK1" + valid len byte.
  try {
    return decryptLegacyBytes(value, purpose, scope);
  } catch {
    throw lastError ?? new Error("Unable to decrypt value");
  }
}

export function reencryptBytes(
  value: Buffer,
  purpose: string,
  scope: string,
): { payload: Buffer; changed: boolean } {
  if (!needsReencryption(value)) {
    return { payload: value, changed: false };
  }
  const plaintext = decryptBytes(value, purpose, scope);
  return { payload: encryptBytes(plaintext, purpose, scope), changed: true };
}

export function encryptValue(value: string, purpose: string, scope: string) {
  return encryptBytes(Buffer.from(value, "utf8"), purpose, scope);
}
export function decryptValue(value: Buffer, purpose: string, scope: string) {
  return decryptBytes(value, purpose, scope).toString("utf8");
}

// Repository identity is a UNIQUE deterministic index: keep FORGIA_REPOSITORY_HMAC_KEY stable
// independently of rotating FORGIA_DB_CREDENTIALS_KEY / FORGIA_ENCRYPTION_KEY.
export const repositoryIdentity = (value: string) =>
  createHmac(
    "sha256",
    legacyKey("repository-identity", getConfig().encryption.repositoryHmacKey),
  )
    .update(value)
    .digest("hex");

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
