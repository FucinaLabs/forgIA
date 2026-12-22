import { X509Certificate, createPublicKey } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import {
  delivery,
  publicKey,
  type Binding,
} from "../shared/schemas/gateway.ts";
import { endpoints, postNode, Refused } from "../runner/transport.ts";
import { ensure, sign } from "./proofs.ts";
import type { gateway } from "./service.ts";

// Only outbound HTTPS to the pinned platform. The same listener accepts
// runner and gateway certificates but authorizes their keys separately.
export async function serveGateway(options: {
  origin: string;
  ca: string;
  grant: Binding;
  signing: CryptoKey;
  transport: string;
  service: ReturnType<typeof gateway>;
  signal: AbortSignal;
}) {
  const { origin, ca, grant, signing, transport, service, signal } = options;
  endpoints.parse({ origins: [origin], ca });
  const url = origin + "/v1/gateway";
  const key = publicKey.parse(
    createPublicKey(transport).export({ format: "jwk" }),
  );
  ensure(JSON.stringify(key) === JSON.stringify(grant.transport));
  let identity: { key: string; cert: string } | undefined;
  let renew = 0;
  const domain = grant.domain;
  while (!signal.aborted && Date.now() < grant.expires) {
    try {
      if (!identity || Date.now() >= renew) {
        const proof = await sign(signing, "forgia-tls", {
          grant,
          issued: Date.now(),
        });
        const result = await postNode(
          url,
          ca,
          undefined,
          { action: "issue", domain, proof },
          signal,
        );
        const { certificate: cert } = z
          .strictObject({ certificate: z.string() })
          .parse(result);
        const certificate = new X509Certificate(cert);
        ensure(certificate.publicKey.equals(createPublicKey(transport)));
        identity = { key: transport, cert };
        renew = Date.parse(certificate.validTo) - 86400000;
      }
      const message = await postNode(
        url,
        ca,
        identity,
        { action: "poll", domain },
        signal,
      );
      if (!message) {
        await wait(300, null, { signal });
        continue;
      }
      const task = delivery.parse(message);
      const response = await service.handle(task.command, task.until);
      if (!signal.aborted)
        await postNode(
          url,
          ca,
          identity,
          { action: "reply", domain, delivery: task.delivery, response },
          signal,
        );
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof Refused && error.status === 403)
        throw Error("Gateway authorization refused");
      await wait(1000, null, { signal }).catch(() => undefined);
    }
  }
}
