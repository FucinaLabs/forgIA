import {
  CompactSign,
  compactVerify,
  importJWK,
  exportJWK,
  generateKeyPair,
} from "jose";
import { z } from "zod";
import {
  binding,
  route,
  publicKey,
  trust,
  type Trust,
  type PublicKey,
  type Binding,
  type Intent,
} from "../shared/schemas/gateway.ts";

export function bytes(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value));
}
export function decode(value: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(value));
}
export function ensure(allowed: unknown): asserts allowed {
  if (!allowed) throw Error("Gateway request refused");
}
export async function makeKey(extractable = false) {
  const pair = await generateKeyPair("ES256", { extractable });
  return {
    key: pair.privateKey,
    public: publicKey.parse(await exportJWK(pair.publicKey)),
  };
}
export function sign(key: CryptoKey, typ: string, value: unknown) {
  return new CompactSign(bytes(value))
    .setProtectedHeader({ alg: "ES256", typ })
    .sign(key);
}
export async function verify<T>(
  key: PublicKey,
  typ: string,
  token: string,
  format: z.ZodType<T>,
) {
  const { payload, protectedHeader } = await compactVerify(
    token,
    await importJWK(publicKey.parse(key), "ES256"),
    { algorithms: ["ES256"] },
  );
  ensure(
    protectedHeader.typ === typ && Object.keys(protectedHeader).length === 2,
  );
  return format.parse(decode(payload));
}
export function sameRoute(a: Binding | Intent, b: Binding | Intent) {
  return (
    JSON.stringify(route.parse(pickRoute(a))) ===
    JSON.stringify(route.parse(pickRoute(b)))
  );
}
function pickRoute({
  v,
  organization,
  domain,
  gateway,
  epoch,
}: Binding | Intent) {
  return { v, organization, domain, gateway, epoch };
}

// The directory is provisioned out of band. Never learn a replacement root,
// grant or epoch from an operational HTTP response.
export async function resolveBinding(pinned: Trust, domain: string) {
  const directory = trust.parse(pinned);
  const grants = await Promise.all(
    directory.grants.map((s) =>
      verify(directory.root, "forgia-binding", s, binding),
    ),
  );
  const found = grants.filter((g) => g.domain === domain);
  ensure(found.length === 1 && found[0]!.expires > Date.now());
  return found[0]!;
}
export function matchIntent(a: Intent, b: Intent) {
  for (const key of Object.keys(b) as (keyof Intent)[])
    ensure(a[key] === b[key]);
}
