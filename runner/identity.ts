import { generateKeyPairSync, randomUUID, X509Certificate } from "node:crypto";
import { readFile, open, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { client, endpoints, Refused } from "./transport.ts";

export async function save(file: string, value: unknown) {
  const tmp = file + "." + randomUUID();
  const fd = await open(tmp, "wx", 0o600);
  try {
    await fd.writeFile(JSON.stringify(value));
    await fd.sync();
  } finally {
    await fd.close();
  }
  await rename(tmp, file);
  const parent = await open(dirname(file), "r");
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}
export async function load(file: string) {
  try {
    if ((await stat(file)).mode & 0o077)
      throw Error("Private files require mode 0600");
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
export function generate() {
  const pair = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return { key: pair.privateKey, publicKey: pair.publicKey };
}
const pair = z.object({ key: z.string(), publicKey: z.string() });
const signed = pair.extend({ cert: z.string() });
const stateSchema = endpoints.extend({
  id: z.uuid(),
  current: signed,
  next: pair.extend({ cert: z.string().optional() }).optional(),
});
const certificate = z.object({ certificate: z.string() });
export async function connect(
  dir: string,
  bootstrap: string,
  signal: AbortSignal,
) {
  const path = join(dir, "identity.json");
  async function register() {
    const pending = join(dir, "pending.json");
    const setup = endpoints
      .extend({ token: z.string() })
      .parse(await load(bootstrap));
    const cached = await load(pending);
    const keys = cached ? pair.parse(cached) : generate();
    if (!cached) await save(pending, keys);
    const enroll = client(setup, () => undefined);
    const result = await enroll(
      { action: "enroll", token: setup.token, publicKey: keys.publicKey },
      signal,
    );
    const { id, certificate: cert } = certificate
      .extend({ id: z.uuid() })
      .parse(result);
    const state = stateSchema.parse({
      ...setup,
      id,
      current: { ...keys, cert },
    });
    await save(path, state);
    await rm(bootstrap, { force: true });
    await rm(pending, { force: true });
    return state;
  }
  const stored = await load(path);
  const state = stored ? stateSchema.parse(stored) : await register();
  const credentials = () => ({
    key: state.current.key,
    cert: state.current.cert,
  });
  const send = client(state, credentials);
  async function rotate(force = false) {
    if (
      !state.next &&
      !force &&
      Date.parse(new X509Certificate(state.current.cert).validTo) >
        Date.now() + 86400000
    )
      return;
    if (!state.next) {
      state.next = generate();
      await save(path, state);
    }
    const next = state.next;
    if (!next.cert) {
      const result = await send(
        { action: "rotate", publicKey: next.publicKey },
        signal,
      );
      next.cert = certificate.parse(result).certificate;
      await save(path, state);
    }
    const candidate = signed.parse(next);
    const activate = client(state, () => ({
      key: candidate.key,
      cert: candidate.cert,
    }));
    try {
      const result = await activate({ action: "activate" }, signal);
      z.object({ id: z.literal(state.id) }).parse(result);
    } catch (error) {
      if (error instanceof Refused && error.status === 403) {
        delete state.next;
        await save(path, state);
      }
      throw error;
    }
    state.current = candidate;
    delete state.next;
    await save(path, state);
  }
  return { id: state.id, send, rotate };
}
