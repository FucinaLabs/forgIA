import type { IncomingMessage } from "node:http";
import { TLSSocket } from "node:tls";
import { createPublicKey, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
  binding,
  control,
  offer,
  publicKey,
  receipt,
  trust,
  type Binding,
  type Command,
} from "../../../shared/schemas/gateway";
import {
  ensure,
  matchIntent,
  resolveBinding,
  sameRoute,
  verify,
} from "../../../gateway/proofs";
import { type Authority, ProtocolError } from "../runners/authority";
import { fail } from "../../lib/security";

type Entry = {
  command: Command;
  until: number;
  sent: boolean;
  authorize: () => Promise<void>;
  finish: (s: string | null) => void;
};
const pending = new Map<string, Entry>();
const online = new Map<string, number>();
const issuance = new Map<string, number>();

async function active(domain: string) {
  const path = process.env.FORGIA_GATEWAY_DIRECTORY;
  if (!path) throw new ProtocolError();
  const directory = trust.parse(JSON.parse(await readFile(path, "utf8")));
  return resolveBinding(directory, domain);
}

export async function gatewayOnline(domain: string, org: string) {
  const grant = await active(domain).catch(() => null);
  return grant?.organization === org && (online.get(domain) ?? 0) > Date.now();
}
async function certificate(ca: Authority, grant: Binding, proof: string) {
  const request = await verify(
    grant.signing,
    "forgia-tls",
    proof,
    z.strictObject({ grant: binding, issued: z.int() }),
  );
  ensure(
    Math.abs(Date.now() - request.issued) < 30000 &&
      JSON.stringify(request.grant) === JSON.stringify(grant),
  );
  const key = grant.domain + ":" + grant.epoch;
  const now = Date.now();
  if ((issuance.get(key) ?? 0) > now) throw new ProtocolError(429);
  for (const [id, expires] of issuance) if (expires < now) issuance.delete(id);
  issuance.set(key, now + 1000);
  const pem = createPublicKey({ key: grant.transport, format: "jwk" })
    .export({ format: "pem", type: "spki" })
    .toString();
  return { certificate: (await ca.client(grant.gateway, pem)).cert };
}

async function take(grant: Binding) {
  for (const [delivery, row] of pending) {
    if (row.sent || !sameRoute(grant, row.command.intent)) continue;
    row.sent = true;
    try {
      await row.authorize();
    } catch {
      row.finish(null);
      continue;
    }
    if (row.until > Date.now() && pending.has(delivery))
      return { delivery, command: row.command, until: row.until };
  }
  return null;
}

async function respond(grant: Binding, id: string, response: string) {
  const row = pending.get(id);
  if (
    !row ||
    !row.sent ||
    row.until <= Date.now() ||
    !sameRoute(grant, row.command.intent)
  )
    throw new ProtocolError(409);
  if (response !== "rejected") {
    const payload =
      row.command.action === "prepare"
        ? await verify(grant.signing, "forgia-offer", response, offer)
        : await verify(grant.signing, "forgia-receipt", response, receipt);
    matchIntent(payload, row.command.intent);
  }
  row.finish(response);
  return { accepted: true };
}

// The public TLS certificate can only be issued to an approved key. Possession
// of that key is required on each poll and response, including after rotation.
export async function gatewayControl(
  req: IncomingMessage,
  ca: Authority,
  input: unknown,
) {
  try {
    const msg = control.parse(input);
    const grant = await active(msg.domain);
    if (msg.action === "issue") return await certificate(ca, grant, msg.proof);
    const socket = req.socket;
    ensure(socket instanceof TLSSocket && socket.authorized);
    const cert = socket.getPeerX509Certificate();
    ensure(cert && Date.parse(cert.validTo) > Date.now());
    const key = publicKey.parse(cert.publicKey.export({ format: "jwk" }));
    ensure(JSON.stringify(key) === JSON.stringify(grant.transport));
    if (msg.action === "reply")
      return await respond(grant, msg.delivery, msg.response);
    const now = Date.now();
    for (const [domain, until] of online)
      if (until < now) online.delete(domain);
    online.set(grant.domain, now + 2500);
    return await take(grant);
  } catch (e) {
    if (e instanceof ProtocolError) throw e;
    throw new ProtocolError();
  }
}

// Single-replica bounded rendezvous for configuration only. There is no
// persistent broker. A restart loses in-flight messages, never auto-retries.
export async function exchangeCredential(
  command: Command,
  authorize: () => Promise<void>,
) {
  const grant = await active(command.intent.domain).catch(() => null);
  if (!grant || !sameRoute(grant, command.intent))
    fail(403, "Operazione non autorizzata.");
  if ((online.get(grant.domain) ?? 0) <= Date.now())
    fail(503, "Servizio non disponibile.");
  if (pending.size >= 128) fail(429, "Troppe richieste.");
  const delivery = randomUUID();
  const answer = await new Promise<string | null>((resolve) => {
    const finish = (value: string | null) => {
      clearTimeout(timer);
      pending.delete(delivery);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 8000);
    pending.set(delivery, {
      command,
      authorize,
      until: Date.now() + 8000,
      sent: false,
      finish,
    });
  });
  if (!answer) fail(503, "Servizio non disponibile.");
  if (answer === "rejected") fail(409, "Operazione rifiutata.");
  return { response: answer };
}
