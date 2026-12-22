import { z } from "zod";
import { connectorName } from "./connector.ts";
const coord = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
export const publicKey = z.strictObject({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: coord,
  y: coord,
});
export const route = z.strictObject({
  v: z.literal(1),
  organization: z.uuid(),
  domain: z.uuid(),
  gateway: z.uuid(),
  epoch: z.int().positive(),
});
export const binding = route.extend({
  signing: publicKey,
  transport: publicKey,
  expires: z.int().positive(),
});
export const application = z.strictObject({
  action: z.enum(["register", "rotate", "replace"]),
  grant: binding,
  nonce: z.uuid(),
  until: z.int(),
});
export const intent = route.extend({
  actor: z.string().min(1).max(128),
  connection: z.uuid(),
  connector: connectorName,
  version: z.int().positive(),
  destination: connectorName,
  operation: z.enum(["put", "revoke"]),
  revision: z.int().nonnegative(),
  requestId: z.uuid(),
});
export const challenge = intent.extend({
  nonce: z.uuid(),
  issued: z.int().positive(),
  expires: z.int().positive(),
});
export const offer = challenge.extend({ key: publicKey });
export const receipt = intent.extend({
  status: z.enum(["active", "revoked"]),
  nextRevision: z.int().positive(),
  validUntil: z.int().positive(),
});
export const signed = z
  .string()
  .max(8192)
  .regex(/^[\w-]+\.[\w-]+\.[\w-]+$/);
const envelope = z
  .string()
  .max(32768)
  .regex(/^[\w-]+\.\.[\w-]+\.[\w-]+\.[\w-]+$/);
export const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("prepare"), intent }),
  z.strictObject({ action: z.literal("submit"), intent, envelope }),
]);
export const control = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("issue"),
    domain: z.uuid(),
    proof: signed,
  }),
  z.strictObject({ action: z.literal("poll"), domain: z.uuid() }),
  z.strictObject({
    action: z.literal("reply"),
    domain: z.uuid(),
    delivery: z.uuid(),
    response: z.union([signed, z.literal("rejected")]),
  }),
]);
export const trust = z.strictObject({
  root: publicKey,
  grants: z.array(signed).max(1024),
});
export const delivery = z.strictObject({
  delivery: z.uuid(),
  command,
  until: z.int().positive(),
});
export type Binding = z.infer<typeof binding>;
export type Intent = z.infer<typeof intent>;
export type Command = z.infer<typeof command>;
export type Trust = z.infer<typeof trust>;
export type PublicKey = z.infer<typeof publicKey>;
export const lifetime = 300_000;
