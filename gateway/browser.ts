import { CompactEncrypt, importJWK } from "jose";
import {
  intent,
  lifetime,
  offer,
  receipt,
  type Intent,
  type Trust,
} from "../shared/schemas/gateway.ts";
import {
  bytes,
  ensure,
  matchIntent,
  resolveBinding,
  sameRoute,
  verify,
} from "./proofs.ts";

async function recipient(directory: Trust, expected: Intent) {
  const binding = await resolveBinding(directory, expected.domain);
  ensure(sameRoute(binding, expected));
  return binding;
}
// Called from the trusted Web bundle with its independently pinned directory.
// The API only ever receives the compact serialization, never a secret field.
export async function sealCredential(
  directory: Trust,
  expected: Intent,
  token: string,
  credential: unknown,
) {
  const target = intent.parse(expected);
  const grant = await recipient(directory, target);
  const { key, ...ticket } = await verify(
    grant.signing,
    "forgia-offer",
    token,
    offer,
  );
  matchIntent(ticket, target);
  const now = Date.now();
  ensure(
    ticket.issued <= now + 5000 &&
      ticket.expires > now &&
      ticket.expires - ticket.issued <= lifetime &&
      ticket.expires <= grant.expires,
  );
  ensure(target.operation === "put" ? credential != null : credential === null);
  const clear = bytes({ ticket, credential });
  try {
    ensure(clear.length <= 20000);
    return await new CompactEncrypt(clear)
      .setProtectedHeader({
        alg: "ECDH-ES",
        enc: "A256GCM",
        typ: "forgia-credential",
        kid: ticket.nonce,
      })
      .encrypt(await importJWK(key, "ECDH-ES"));
  } finally {
    clear.fill(0);
  }
}
export async function verifyReceipt(
  directory: Trust,
  expected: Intent,
  token: string,
) {
  const target = intent.parse(expected);
  const grant = await recipient(directory, target);
  const ack = await verify(grant.signing, "forgia-receipt", token, receipt);
  matchIntent(ack, target);
  ensure(
    ack.validUntil > Date.now() &&
      ack.validUntil <= grant.expires &&
      ack.nextRevision === target.revision + 1 &&
      ack.status === (target.operation === "put" ? "active" : "revoked"),
  );
  return {
    connection: ack.connection,
    revision: ack.nextRevision,
    status: ack.status,
  };
}
