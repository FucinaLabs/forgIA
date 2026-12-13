import { randomUUID } from "node:crypto";
import { z } from "zod";
import type pg from "pg";
import { getDatabase, transaction } from "../../lib/database";
import { fail } from "../../lib/security";
import { encryptValue, decryptValue } from "../../lib/encryption";
import { lockProjects } from "../projects/policy";
import { assertGlobalCapability } from "../access/service";
import {
  aiCommandSchema,
  aiLoginStateSchema,
  oauthCredentialSchema,
  aiModelsSchema,
  type AiConnection,
} from "../../../shared/schemas/ai";
import { aiRuntime } from "./transport";
async function authorizeAi(db: pg.PoolClient, actor: string) {
  await assertGlobalCapability(db, actor, "integrations.view");
}
const select = `SELECT provider,model,models,revision,is_default AS "isDefault" FROM forgia_ai_connection WHERE owner_id=$1`;
export async function listAi(actor: string) {
  return transaction(async (db) => {
    await authorizeAi(db, actor);
    return {
      items: (
        await db.query<AiConnection>(select + " ORDER BY provider", [actor])
      ).rows,
    };
  });
}
const scope = (actor: string, provider: string) => `${actor}:${provider}`;
async function audit(
  db: pg.PoolClient,
  actor: string,
  action: string,
  provider: string,
) {
  await db.query(
    "INSERT INTO forgia_audit(actor_id,action,target_id) VALUES($1,$2,$3)",
    [actor, action, provider],
  );
}
export async function aiCommand(
  actor: string,
  input: z.infer<typeof aiCommandSchema>,
) {
  const database = getDatabase();
  if (input.action === "start") {
    await transaction(async (db) => {
      await authorizeAi(db, actor);
    }, database);
    const login = aiLoginStateSchema.parse(await aiRuntime(input));
    try {
      await transaction(async (db) => {
        await lockProjects(db);
        await authorizeAi(db, actor);
        await db.query(
          "DELETE FROM forgia_ai_login WHERE owner_id=$1 AND provider=$2",
          [actor, input.provider],
        );
        await db.query(
          "INSERT INTO forgia_ai_login(id,owner_id,provider) VALUES($1,$2,$3)",
          [login.id, actor, input.provider],
        );
      }, database);
    } catch (error) {
      await aiRuntime({ action: "cancel", id: login.id }).catch(() => {});
      throw error;
    }
    return login;
  }
  if (input.action === "configure" || input.action === "disconnect")
    return transaction(async (db) => {
      await lockProjects(db);
      await authorizeAi(db, actor);
      const row = (
        await db.query<AiConnection>(select + " AND provider=$2 FOR UPDATE", [
          actor,
          input.provider,
        ])
      ).rows[0];
      if (!row) fail(404, "Collegamento AI non trovato.");
      if (row.revision !== input.revision)
        fail(409, "Il collegamento AI è cambiato. Aggiorna i dati.");
      if (input.action === "disconnect") {
        await db.query(
          "DELETE FROM forgia_ai_connection WHERE owner_id=$1 AND provider=$2",
          [actor, input.provider],
        );
        await db.query(
          "DELETE FROM forgia_ai_login WHERE owner_id=$1 AND provider=$2",
          [actor, input.provider],
        );
      } else {
        if (!row.models.some((m) => m.id === input.model))
          fail(400, "Scegli un modello disponibile.");
        if (input.isDefault)
          await db.query(
            "UPDATE forgia_ai_connection SET is_default=false,revision=revision+1 WHERE owner_id=$1 AND provider<>$2 AND is_default",
            [actor, input.provider],
          );
        await db.query(
          "UPDATE forgia_ai_connection SET model=$3,is_default=$4,revision=revision+1 WHERE owner_id=$1 AND provider=$2",
          [actor, input.provider, input.model, input.isDefault],
        );
      }
      await audit(
        db,
        actor,
        input.action === "disconnect" ? "ai.disconnected" : "ai.configured",
        input.provider,
      );
      return { ok: true };
    }, database);
  const pending = await transaction(async (db) => {
    await authorizeAi(db, actor);
    const row = (
      await db.query<{ provider: string }>(
        "SELECT provider FROM forgia_ai_login WHERE id=$1 AND owner_id=$2 AND expires_at>now()",
        [input.id, actor],
      )
    ).rows[0];
    if (!row) fail(404, "Accesso AI scaduto. Avvia un nuovo collegamento.");
    return row;
  }, database);
  if (input.action === "cancel") {
    await database.query(
      "DELETE FROM forgia_ai_login WHERE id=$1 AND owner_id=$2",
      [input.id, actor],
    );
    await aiRuntime(input).catch(() => {});
    return { ok: true };
  }
  const raw = await aiRuntime(input);
  const internal = aiLoginStateSchema
    .extend({
      credential: oauthCredentialSchema.optional(),
      models: aiModelsSchema.optional(),
    })
    .parse(raw);
  const state = internal;
  // Strip secret transport fields explicitly instead of passing the internal object to the UI.
  const publicState = {
    id: state.id,
    state: state.state,
    ...(state.url ? { url: state.url } : {}),
    ...(state.code ? { code: state.code } : {}),
    ...(state.message ? { message: state.message } : {}),
    ...(state.prompt ? { prompt: state.prompt } : {}),
  };
  if (internal.state === "complete") {
    if (!internal.credential || !internal.models?.length)
      fail(502, "Nessun modello disponibile per questo account AI.");
    await transaction(async (db) => {
      await lockProjects(db);
      await authorizeAi(db, actor);
      if (
        !(
          await db.query(
            "DELETE FROM forgia_ai_login WHERE id=$1 AND owner_id=$2 RETURNING id",
            [input.id, actor],
          )
        ).rowCount
      )
        fail(409, "Accesso AI superato da un altro collegamento.");
      const existing = (
        await db.query<AiConnection>(select + " AND provider=$2 FOR UPDATE", [
          actor,
          pending.provider,
        ])
      ).rows[0];
      const model =
        existing?.model && internal.models!.some((m) => m.id === existing.model)
          ? existing.model
          : "";
      await db.query(
        `INSERT INTO forgia_ai_connection(owner_id,provider,credential_encrypted,models,model) VALUES($1,$2,$3,$4,$5) ON CONFLICT(owner_id,provider) DO UPDATE SET credential_encrypted=EXCLUDED.credential_encrypted,models=EXCLUDED.models,model=EXCLUDED.model,revision=forgia_ai_connection.revision+1`,
        [
          actor,
          pending.provider,
          encryptValue(
            JSON.stringify(internal.credential),
            "ai-credential",
            scope(actor, pending.provider),
          ),
          JSON.stringify(internal.models),
          model,
        ],
      );
      await audit(db, actor, "ai.connected", pending.provider);
    }, database);
    await aiRuntime({ action: "cancel", id: input.id }).catch(() => {});
  }
  if (internal.state !== "complete")
    await transaction(async (db) => {
      await authorizeAi(db, actor);
      if (
        !(
          await db.query(
            "SELECT 1 FROM forgia_ai_login WHERE id=$1 AND owner_id=$2 AND expires_at>now()",
            [input.id, actor],
          )
        ).rowCount
      )
        fail(409, "Accesso AI superato da un altro collegamento.");
    }, database);
  return publicState;
}
export async function defaultAi(db: pg.PoolClient, actor: string) {
  await authorizeAi(db, actor);
  const row = (
    await db.query<AiConnection>(select + " AND is_default AND model<>''", [
      actor,
    ])
  ).rows[0];
  if (!row)
    fail(
      409,
      "Collega il tuo account AI e scegli il modello predefinito in Integrazioni.",
    );
  return row;
}
export async function interviewAi(
  db: pg.PoolClient,
  actor: string,
  input: { provider: string; model: string; revision: number },
) {
  await authorizeAi(db, actor);
  const row = (
    await db.query<AiConnection>(select + " AND provider=$2", [
      actor,
      input.provider,
    ])
  ).rows[0];
  if (!row || row.revision !== input.revision)
    fail(409, "Il collegamento AI è cambiato. Aggiorna i dati.");
  if (!row.models.some((model) => model.id === input.model))
    fail(400, "Scegli un modello disponibile.");
}
export async function acquireAi(actor: string, provider: string) {
  const database = getDatabase();
  return transaction(async (db) => {
    await lockProjects(db);
    await authorizeAi(db, actor);
    const row = (
      await db.query<{ encrypted: Buffer; revision: number; busy: boolean }>(
        `SELECT credential_encrypted AS encrypted,revision,lease_until>now() AS busy FROM forgia_ai_connection WHERE owner_id=$1 AND provider=$2 FOR UPDATE`,
        [actor, provider],
      )
    ).rows[0];
    if (!row) fail(409, "Collega il tuo account AI in Integrazioni.");
    if (row.busy)
      fail(
        409,
        "Questo account AI sta completando un’altra attività. Riprova tra poco.",
      );
    const credential = oauthCredentialSchema.parse(
      JSON.parse(
        decryptValue(row.encrypted, "ai-credential", scope(actor, provider)),
      ),
    );
    const resolved = z
      .strictObject({ credential: oauthCredentialSchema })
      .parse(await aiRuntime({ action: "resolve", provider, credential }));
    const lease = randomUUID();
    await db.query(
      "UPDATE forgia_ai_connection SET credential_encrypted=$3,lease_id=$4,lease_until=now()+interval '3 minutes' WHERE owner_id=$1 AND provider=$2",
      [
        actor,
        provider,
        encryptValue(
          JSON.stringify(resolved.credential),
          "ai-credential",
          scope(actor, provider),
        ),
        lease,
      ],
    );
    return { credential: resolved.credential, lease, revision: row.revision };
  }, database);
}
export async function assertAiCurrent(
  db: pg.PoolClient,
  actor: string,
  provider: string,
  lease: string,
  revision: number,
) {
  await authorizeAi(db, actor);
  if (
    !(
      await db.query(
        "SELECT 1 FROM forgia_ai_connection WHERE owner_id=$1 AND provider=$2 AND lease_id=$3 AND revision=$4 AND lease_until>now()",
        [actor, provider, lease, revision],
      )
    ).rowCount
  )
    fail(409, "Il collegamento AI è cambiato. Riprova l’intervista.");
}
export async function releaseAi(
  actor: string,
  provider: string,
  lease: string,
) {
  await getDatabase().query(
    "UPDATE forgia_ai_connection SET lease_id=NULL,lease_until=NULL WHERE owner_id=$1 AND provider=$2 AND lease_id=$3",
    [actor, provider, lease],
  );
}
