import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { test } from "node:test";

test("FGK1 keyring supports domain-separated keys, legacy v1/SMTP decryption, and rotation", async () => {
  const authSecret = "a".repeat(40);
  const oldKey = "o".repeat(40);
  const dbKey = "d".repeat(40);
  const smtpKey = "m".repeat(40);
  const filesKey = "f".repeat(40);
  const knowledgeKey = "k".repeat(40);
  const diagnosticsKey = "g".repeat(40);
  const hmacKey = "h".repeat(40);

  process.env.DATABASE_URL = "postgresql://forgia:test@127.0.0.1:5432/forgia";
  process.env.BETTER_AUTH_SECRET = authSecret;
  process.env.FORGIA_BOOTSTRAP_TOKEN = "b".repeat(40);
  process.env.FORGIA_ENCRYPTION_KEY = "e".repeat(40);
  process.env.FORGIA_ENCRYPTION_KEY_ID = "k2";
  process.env.FORGIA_ENCRYPTION_KEYS = JSON.stringify({ k1: oldKey });
  process.env.FORGIA_DB_CREDENTIALS_KEY = dbKey;
  process.env.FORGIA_REPOSITORY_HMAC_KEY = hmacKey;
  process.env.FORGIA_SMTP_KEY = smtpKey;
  process.env.FORGIA_KNOWLEDGE_KEY = knowledgeKey;
  process.env.FORGIA_FILES_KEY = filesKey;
  process.env.FORGIA_DIAGNOSTICS_KEY = diagnosticsKey;

  const {
    decryptValue,
    encryptBytes,
    encryptValue,
    needsReencryption,
    parseEnvelopeHeader,
    reencryptBytes,
    repositoryIdentity,
  } = await import("../../server/lib/encryption.ts");
  const { decryptSmtp, encryptSmtp } = await import("../../server/lib/smtp.ts");

  // New writes use FGK1 + active keyId "k2".
  const encDb = encryptValue("secret-token", "ticketing-key", "sys:user");
  const header = parseEnvelopeHeader(encDb);
  assert.equal(header.version, "fgk1");
  assert.equal(header.keyId, "k2");
  assert.equal(needsReencryption(encDb), false);
  assert.equal(
    decryptValue(encDb, "ticketing-key", "sys:user"),
    "secret-token",
  );
  // Purpose/scope binding prevents cross-context decryption.
  assert.throws(() => decryptValue(encDb, "git-token", "sys:user"));
  assert.throws(() => decryptValue(encDb, "ticketing-key", "other:user"));

  // Legacy v1 payload encrypted with BETTER_AUTH_SECRET remains readable and re-encryptable.
  const v1Key = createHash("sha256")
    .update("forgia:knowledge-content:v1\0")
    .update(authSecret)
    .digest();
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", v1Key, nonce);
  cipher.setAAD(Buffer.from("org:doc"));
  const legacyKnowledge = Buffer.concat([
    nonce,
    cipher.update("legacy-knowledge-text", "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  assert.equal(needsReencryption(legacyKnowledge), true);
  assert.equal(
    decryptValue(legacyKnowledge, "knowledge-content", "org:doc"),
    "legacy-knowledge-text",
  );
  const rotatedKnowledge = reencryptBytes(
    legacyKnowledge,
    "knowledge-content",
    "org:doc",
  );
  assert.equal(rotatedKnowledge.changed, true);
  assert.equal(parseEnvelopeHeader(rotatedKnowledge.payload).keyId, "k2");
  assert.equal(
    decryptValue(rotatedKnowledge.payload, "knowledge-content", "org:doc"),
    "legacy-knowledge-text",
  );

  // Retired FGK1 key "k1" decrypts via FORGIA_ENCRYPTION_KEYS and rotates cleanly to "k2".
  const { hkdfSync } = await import("node:crypto");
  const k1Derived = Buffer.from(
    hkdfSync("sha256", oldKey, "forgia-key-v2", "forgia:git-token:k1", 32),
  );
  const k1Nonce = randomBytes(12);
  const k1Cipher = createCipheriv("aes-256-gcm", k1Derived, k1Nonce);
  k1Cipher.setAAD(Buffer.from("git-token:k1:org:repo"));
  const k1Payload = Buffer.concat([
    Buffer.from("FGK1", "ascii"),
    Buffer.from([2]),
    Buffer.from("k1", "utf8"),
    k1Nonce,
    k1Cipher.update("old-git-secret", "utf8"),
    k1Cipher.final(),
    k1Cipher.getAuthTag(),
  ]);
  assert.equal(needsReencryption(k1Payload), true);
  assert.equal(
    decryptValue(k1Payload, "git-token", "org:repo"),
    "old-git-secret",
  );
  const rotatedGit = reencryptBytes(k1Payload, "git-token", "org:repo");
  assert.equal(rotatedGit.changed, true);
  assert.equal(parseEnvelopeHeader(rotatedGit.payload).keyId, "k2");
  assert.equal(
    decryptValue(rotatedGit.payload, "git-token", "org:repo"),
    "old-git-secret",
  );

  // Unified SMTP format writes FGK1 and still reads legacy [nonce | tag | ciphertext].
  const unifiedSmtp = encryptSmtp("smtp-pass", "org-1");
  assert.equal(parseEnvelopeHeader(unifiedSmtp).version, "fgk1");
  assert.equal(decryptSmtp(unifiedSmtp, "org-1"), "smtp-pass");

  const legacySmtpKey = createHash("sha256")
    .update("forgia:smtp:v1\0")
    .update(authSecret)
    .digest();
  const sNonce = randomBytes(12);
  const sCipher = createCipheriv("aes-256-gcm", legacySmtpKey, sNonce);
  sCipher.setAAD(Buffer.from("org-1"));
  const sBody = Buffer.concat([
    sCipher.update("legacy-smtp", "utf8"),
    sCipher.final(),
  ]);
  const legacySmtp = Buffer.concat([sNonce, sCipher.getAuthTag(), sBody]);
  assert.equal(needsReencryption(legacySmtp), true);
  assert.equal(decryptSmtp(legacySmtp, "org-1"), "legacy-smtp");

  // Files/diagnostics/HMAC helpers work independently.
  const encFile = encryptBytes(Buffer.from("img"), "resource-logo", "org:c:1");
  assert.equal(parseEnvelopeHeader(encFile).keyId, "k2");
  assert.equal(repositoryIdentity("https://example.com/r.git").length, 64);
});
