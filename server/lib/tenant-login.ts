import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

export function tenantLogin(id: string, secret: string) {
  if (!secret || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
    throw new Error("Invalid database credentials");
  const user = "forgia_org_" + id.replaceAll("-", "");
  const password = createHmac("sha256", secret)
    .update("forgia:tenant:" + id)
    .digest("hex");
  return { user, password };
}

// Send only a PostgreSQL SCRAM verifier to the provisioning function.
export function loginVerifier(id: string, secret: string) {
  const { password } = tenantLogin(id, secret);
  const salt = randomBytes(16);
  const key = pbkdf2Sync(password, salt, 4096, 32, "sha256");
  const stored = createHash("sha256")
    .update(createHmac("sha256", key).update("Client Key").digest())
    .digest("base64");
  const server = createHmac("sha256", key)
    .update("Server Key")
    .digest("base64");
  return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${stored}:${server}`;
}
