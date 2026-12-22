// The only executable connector in this milestone is a local synthetic
// validator. No arbitrary URL, provider extension or remote dispatch.
import { parseArgs } from "node:util";
import { createPublicKey, randomBytes } from "node:crypto";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { request } from "node:http";
import { z } from "zod";
import { importPKCS8 } from "jose";
import { generate, load, save } from "../runner/identity.ts";
import {
  application,
  type Binding,
  publicKey,
  trust,
} from "../shared/schemas/gateway.ts";
import { ensure, resolveBinding, sign } from "./proofs.ts";
import { custody } from "./storage.ts";
import { gateway, localTarget } from "./service.ts";
import { serveGateway } from "./client.ts";

const { values } = parseArgs({
  options: {
    state: { type: "string", default: "/var/lib/forgia/gateway" },
    keys: { type: "string", default: "/var/lib/forgia/gateway-keys" },
    action: { type: "string", default: "serve" },
  },
});
const { state, keys, action } = values;
process.umask(0o077);
const pair = z.strictObject({ key: z.string(), publicKey: z.string() });
const stored = z.strictObject({
  signing: pair,
  transport: pair,
  master: z.string().regex(/^[a-f0-9]{64}$/),
});
const configuration = z.strictObject({
  directory: trust,
  domain: z.uuid(),
  origin: z.string(),
  ca: z.string(),
  destination: z.literal("workshop"),
});
const publicOf = (key: string) =>
  publicKey.parse(createPublicKey(key).export({ format: "jwk" }));

function validate(path: string, secret: string, signal: AbortSignal) {
  return new Promise<boolean>((resolve, reject) => {
    const call = request(
      {
        socketPath: path,
        method: "POST",
        path: "/verify",
        agent: false,
        signal,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 204);
      },
    );
    call.on("error", reject);
    call.end(secret);
  });
}
function synthetic() {
  return localTarget(
    "workshop",
    { path: join(state, "sensor.sock") },
    {
      manifest: {
        kind: "sensor",
        protocol: 1,
        version: 1,
        authentication: "api-key",
        subject: "personal",
        operations: [
          {
            name: "verify",
            effect: "read",
            retry: "safe",
            flow: "unary",
            residency: "customer",
            limits: {
              timeoutMs: 5000,
              concurrency: 1,
              maxBytes: 4096,
              perMinute: 60,
            },
          },
        ],
      },
      config: z.strictObject({ path: z.string() }),
      credential: z.string().startsWith("synthetic-").max(4096),
      verify: (config, value, signal) => validate(config.path, value, signal),
    },
  );
}
async function run() {
  const directory = join(keys, "private");
  const path = join(directory, "identity.json");
  if (action === "initialize") {
    // Exclusive directory creation prevents a second bootstrap replacing keys.
    await mkdir(keys, { mode: 0o700, recursive: true });
    await mkdir(directory, { mode: 0o700 });
    await mkdir(state, { mode: 0o700, recursive: true });
    const signing = generate(),
      transport = generate();
    await save(path, {
      signing,
      transport,
      master: randomBytes(32).toString("hex"),
    });
    await save(join(state, "public.json"), {
      signing: publicOf(signing.key),
      transport: publicOf(transport.key),
    });
    return;
  }
  const privateState = stored.parse(await load(path));
  const signing = await importPKCS8(privateState.signing.key, "ES256");
  function checkKeys(grant: Binding) {
    ensure(
      JSON.stringify(grant.signing) ===
        JSON.stringify(publicOf(privateState.signing.key)) &&
        JSON.stringify(grant.transport) ===
          JSON.stringify(publicOf(privateState.transport.key)),
    );
  }
  if (action === "prove") {
    const challenge = application.parse(
      await load(join(state, "request.json")),
    );
    checkKeys(challenge.grant);
    ensure(challenge.until > Date.now());
    await save(
      join(state, "proof.json"),
      await sign(signing, "forgia-registration", challenge),
    );
    return;
  }
  const config = configuration.parse(await load(join(state, "settings.json")));
  const grant = await resolveBinding(config.directory, config.domain);
  checkKeys(grant);
  const vault = custody(
    join(state, "custody.db"),
    grant,
    Buffer.from(privateState.master, "hex"),
  );
  try {
    if (action === "provision") {
      await vault.initialize();
      return;
    }
    ensure(action === "serve");
    await vault.authenticate();
    const broker = gateway(grant, signing, vault, [synthetic()]);
    const stop = new AbortController();
    process.once("SIGTERM", () => stop.abort());
    process.once("SIGINT", () => stop.abort());
    try {
      await serveGateway({
        origin: config.origin,
        ca: config.ca,
        grant,
        signing,
        transport: privateState.transport.key,
        service: broker,
        signal: stop.signal,
      });
    } finally {
      broker.close();
    }
  } finally {
    vault.close();
  }
}
await run().catch(() => {
  console.error("Gateway unavailable");
  process.exitCode = 1;
});
