import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { z } from "zod";
import type pg from "pg";

export const credentials = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().trim().toLowerCase().max(254),
  password: z.string().min(12).max(128),
});

export async function preparePerson(input: z.infer<typeof credentials>) {
  return {
    ...input,
    id: randomUUID(),
    passwordHash: await hashPassword(input.password),
  };
}

export async function insertPerson(
  client: pg.PoolClient,
  person: Awaited<ReturnType<typeof preparePerson>>,
  isAdmin: boolean,
  emailVerified: boolean,
) {
  await client.query(
    'INSERT INTO public."user" (id, name, email, "isAdmin", "emailVerified") VALUES ($1, $2, $3, $4, $5)',
    [person.id, person.name, person.email, isAdmin, emailVerified],
  );
  await client.query(
    'INSERT INTO public.account (id, "accountId", "providerId", "userId", password) VALUES ($1, $2, $3, $2, $4)',
    [randomUUID(), person.id, "credential", person.passwordHash],
  );
}
