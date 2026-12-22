import { randomUUID, createHash } from "node:crypto";
import { compactDecrypt, exportJWK, generateKeyPair } from "jose";
import { z } from "zod";
import {
  connectorManifest,
  type Connector,
} from "../shared/schemas/connector.ts";
import {
  receipt as receiptSchema,
  challenge,
  command,
  lifetime,
  publicKey,
  type Binding,
  type Intent,
} from "../shared/schemas/gateway.ts";
import {
  verify,
  decode,
  ensure,
  matchIntent,
  sameRoute,
  sign,
} from "./proofs.ts";
import type { Custody } from "./storage.ts";

const body = z.strictObject({
  ticket: challenge,
  credential: z.json().nullable(),
});
type Pending = { ticket: z.infer<typeof challenge>; privateKey: CryptoKey };
type LocalTarget = {
  name: string;
  kind: string;
  version: number;
  check: (input: unknown, signal: AbortSignal) => Promise<boolean>;
};
export function localTarget<C, S>(
  name: string,
  config: unknown,
  connector: Connector<C, S>,
): LocalTarget {
  const manifest = connectorManifest.parse(connector.manifest);
  ensure(
    manifest.subject === "personal" &&
      ["api-key", "pat"].includes(manifest.authentication),
  );
  const settings = connector.config.parse(config);
  return {
    name,
    kind: manifest.kind,
    version: manifest.version,
    check: (input, signal) =>
      connector.verify(settings, connector.credential.parse(input), signal),
  };
}

async function decrypt(pending: Pending, envelope: string) {
  const { plaintext, protectedHeader } = await compactDecrypt(
    envelope,
    pending.privateKey,
    {
      keyManagementAlgorithms: ["ECDH-ES"],
      contentEncryptionAlgorithms: ["A256GCM"],
    },
  );
  try {
    ensure(
      protectedHeader.kid === pending.ticket.nonce &&
        protectedHeader.typ === "forgia-credential",
    );
    const data = body.parse(decode(plaintext));
    ensure(JSON.stringify(data.ticket) === JSON.stringify(pending.ticket));
    return data.credential;
  } finally {
    plaintext.fill(0);
  }
}

export function gateway(
  grant: Binding,
  signing: CryptoKey,
  vault: Custody,
  targets: LocalTarget[],
) {
  const waiting = new Map<string, Pending>();
  const prune = () => {
    for (const [id, p] of waiting)
      if (p.ticket.expires <= Date.now()) waiting.delete(id);
  };
  const timer = setInterval(prune, 1000);
  timer.unref();
  function select(request: Intent) {
    ensure(sameRoute(grant, request) && grant.expires > Date.now());
    const target = targets.find(
      (t) =>
        t.name === request.destination &&
        t.kind === request.connector &&
        t.version === request.version,
    );
    ensure(target);
    return target;
  }
  async function prepare(request: Intent) {
    prune();
    const current = await vault.inspect(request);
    ensure(
      current.revision === request.revision &&
        (request.operation === "put" || current.active),
    );
    ensure(waiting.size < 128 && !waiting.has(request.requestId));
    const pair = await generateKeyPair("ECDH-ES", { crv: "P-256" });
    const issued = Date.now();
    const ticket = {
      ...request,
      nonce: randomUUID(),
      issued,
      expires: Math.min(issued + lifetime, grant.expires),
    };
    const key = publicKey.parse(await exportJWK(pair.publicKey));
    waiting.set(request.requestId, { ticket, privateKey: pair.privateKey });
    return sign(signing, "forgia-offer", { ...ticket, key });
  }
  async function submit(
    request: Intent,
    envelope: string,
    target: LocalTarget,
    deadline: number,
  ) {
    const hash = createHash("sha256").update(envelope).digest("hex");
    const current = await vault.inspect(request);
    if (current.requestId === request.requestId) {
      ensure(current.hash === hash && current.receipt);
      const ack = await verifyReceiptForReplay(current.receipt, request);
      return ack;
    }
    const pending = waiting.get(request.requestId);
    ensure(pending && current.revision === request.revision);
    matchIntent(pending.ticket, request);
    waiting.delete(request.requestId);
    const expires = Math.min(pending.ticket.expires, deadline);
    ensure(expires > Date.now());
    const credential = await decrypt(pending, envelope);
    if (request.operation === "put") {
      ensure(credential !== null);
      const signal = AbortSignal.timeout(
        Math.max(1, Math.min(5000, expires - Date.now())),
      );
      ensure(await target.check(credential, signal));
      signal.throwIfAborted();
    } else ensure(current.active && credential === null);
    const receipt = await sign(signing, "forgia-receipt", {
      ...request,
      status: credential === null ? "revoked" : "active",
      nextRevision: request.revision + 1,
      validUntil: pending.ticket.expires,
    });
    ensure(expires > Date.now());
    await vault.commit({
      intent: request,
      credential,
      fingerprint: hash,
      receipt,
    });
    return receipt;
  }
  async function verifyReceiptForReplay(token: string, request: Intent) {
    const ack = await verify(
      grant.signing,
      "forgia-receipt",
      token,
      receiptSchema,
    );
    matchIntent(ack, request);
    ensure(ack.validUntil > Date.now());
    return token;
  }
  return {
    async validateStored(request: Intent) {
      try {
        const target = select(request);
        return await vault.validateStored(request, (value) =>
          target.check(value, AbortSignal.timeout(5000)),
        );
      } catch {
        return false;
      }
    },
    async handle(raw: unknown, deadline = Date.now() + 10000) {
      try {
        const input = command.parse(raw);
        ensure(deadline > Date.now());
        const target = select(input.intent);
        return input.action === "prepare"
          ? await prepare(input.intent)
          : await submit(input.intent, input.envelope, target, deadline);
      } catch {
        return "rejected";
      }
    },
    close() {
      clearInterval(timer);
      waiting.clear();
    },
  };
}
