import { z } from "zod";
import { getConfig } from "../lib/config";
import { transaction } from "../lib/database";
import { credentials, insertPerson, preparePerson } from "../lib/people";
import {
  audit,
  body,
  clientAddress,
  fail,
  limited,
  secretMatches,
} from "../lib/security";

export default defineEventHandler(async (event) => {
  const input = await body(
    event,
    credentials
      .extend({
        bootstrapToken: z.string().max(256),
        instanceName: z.string().trim().min(1).max(120),
      })
      .strict(),
  );
  await limited(`setup:${clientAddress(event)}`, 5, 900);
  if (!secretMatches(input.bootstrapToken, getConfig().bootstrapToken))
    fail(403, "Codice di installazione non valido.");
  const person = await preparePerson(input);
  await transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(50481501)");
    if (
      (await client.query("SELECT id FROM forgia_instance")).rowCount ||
      (await client.query('SELECT id FROM "user" LIMIT 1')).rowCount
    ) {
      fail(409, "La configurazione iniziale è già stata completata.");
    }
    await insertPerson(client, person, true, false);
    await client.query(
      "INSERT INTO forgia_instance (id, name) VALUES (1, $1)",
      [input.instanceName],
    );
    await audit(client, person.id, "instance.created", person.id);
  });
  setResponseStatus(event, 201);
  return { created: true };
});
