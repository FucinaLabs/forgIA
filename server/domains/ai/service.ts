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
  selectableAiModels,
  type AiConnection,
  type AiSelection,
} from "../../../shared/schemas/ai";
import { aiRuntime } from "./transport";
async function authorizeAi(db: pg.PoolClient, actor: string) {
  await assertGlobalCapability(db, actor, "integrations.view");
}
const selectPersonal = `SELECT provider,connection_instance AS "instanceId",base_url AS "baseUrl",model,models,revision,is_default AS "isDefault" FROM forgia_ai_connection WHERE owner_id=$1`;

function normalizeBaseUrl(raw?: string) {
  const value = (raw || "").trim().replace(/\/+$/, "");
  if (!value) fail(400, "Inserisci l’URL base del server OpenAI-compatible.");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    fail(400, "URL base non valido.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    fail(400, "L’URL base deve usare http:// o https://.");
  if (parsed.username || parsed.password)
    fail(400, "L’URL base non può contenere credenziali.");
  if (parsed.search || parsed.hash)
    fail(400, "L’URL base non può contenere parametri di query o frammenti.");
  return value;
}

export async function listAi(actor: string) {
  return transaction(async (db) => {
    await authorizeAi(db, actor);
    return {
      items: (
        await db.query<AiConnection>(selectPersonal + " ORDER BY provider", [
          actor,
        ])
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
type KeyConnection = {
  credential: z.infer<typeof apiKeyCredentialSchema>;
  baseUrl: string;
  expected: string | null;
};

async function connectionStamp(
  db: pg.PoolClient,
  actor: string,
  provider: AiConnection["provider"],
) {
  const { rows } = await db.query<{ stamp: string }>(
    "SELECT connection_instance::text||':'||revision::text AS stamp FROM forgia_ai_connection WHERE owner_id=$1 AND provider=$2",
    [actor, provider],
  );
  return rows[0]?.stamp ?? null;
}

// Called with the project lock after authorization, once discovery has finished.
// Never turn a different model or endpoint into the user's default on reconnect.
async function storeConnection(
  db: pg.PoolClient,
  actor: string,
  provider: AiConnection["provider"],
  models: AiConnection["models"],
  input: KeyConnection | { credential: z.infer<typeof oauthCredentialSchema> },
) {
  const existing = (
    await db.query<Pick<AiConnection, "model" | "baseUrl"> & { stamp: string }>(
      `SELECT model,base_url AS "baseUrl",connection_instance::text||':'||revision::text AS stamp
     FROM forgia_ai_connection WHERE owner_id=$1 AND provider=$2 FOR UPDATE`,
      [actor, provider],
    )
  ).rows[0];
  if ("expected" in input && input.expected !== (existing?.stamp ?? null))
    fail(409, "Il collegamento AI è cambiato. Aggiorna i dati.");
  const { credential } = input;
  const endpoint = "baseUrl" in input ? input.baseUrl : "";
  let model = "";
  if (!existing && credential.type === "api_key") model = models[0]?.id ?? "";
  if (
    existing?.model &&
    existing.baseUrl === endpoint &&
    selectableAiModels({ provider, models, model: existing.model }).some(
      (item) => item.id === existing.model,
    )
  )
    model = existing.model;
  await db.query(
    `INSERT INTO forgia_ai_connection(owner_id,provider,credential_encrypted,base_url,models,model)
     VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT(owner_id,provider) DO UPDATE SET
       credential_encrypted=EXCLUDED.credential_encrypted,
       base_url=EXCLUDED.base_url,
       models=EXCLUDED.models,
       model=EXCLUDED.model,
       is_default=forgia_ai_connection.is_default AND EXCLUDED.model<>'',
       revision=forgia_ai_connection.revision+1`,
    [
      actor,
      provider,
      encryptValue(
        JSON.stringify(credential),
        "ai-credential",
        scope(actor, provider),
      ),
      endpoint,
      JSON.stringify(models),
      model,
    ],
  );
  await audit(db, actor, "ai.connected", provider);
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
    let replacedIds: string[] = [];
    try {
      await transaction(async (db) => {
        await lockProjects(db);
        await authorizeAi(db, actor);
        replacedIds = (
          await db.query<{ id: string }>(
            "DELETE FROM forgia_ai_login WHERE owner_id=$1 AND provider=$2 RETURNING id",
            [actor, input.provider],
          )
        ).rows.map((r) => r.id);
        await db.query(
          "INSERT INTO forgia_ai_login(id,owner_id,provider) VALUES($1,$2,$3)",
          [login.id, actor, input.provider],
        );
      }, database);
    } catch (error) {
      await aiRuntime({ action: "cancel", id: login.id }, true).catch(() => {});
      throw error;
    }
    await Promise.all(
      replacedIds.map((id) =>
        aiRuntime({ action: "cancel", id }, true).catch(() => {}),
      ),
    );
    return login;
  }
  if (input.action === "connectKey") {
    const baseUrl =
      input.provider === "openai-compatible"
        ? normalizeBaseUrl(input.baseUrl)
        : "";
    const apiKey = input.apiKey.trim();
    if (input.provider !== "openai-compatible" && !apiKey)
      fail(400, "Inserisci la chiave API.");
    const expected = await transaction(async (db) => {
      await authorizeAi(db, actor);
      return connectionStamp(db, actor, input.provider);
    }, database);
    const fetched = z.strictObject({ models: aiModelsSchema }).parse(
      await aiRuntime({
        action: "models",
        provider: input.provider,
        apiKey,
        ...(baseUrl ? { baseUrl } : {}),
      }),
    );
    if (input.provider !== "openai-compatible" && fetched.models.length === 0)
      fail(400, "Chiave API non valida o nessun modello disponibile.");
    return transaction(async (db) => {
      await lockProjects(db);
      await authorizeAi(db, actor);
      await storeConnection(db, actor, input.provider, fetched.models, {
        credential: { type: "api_key", apiKey },
        baseUrl,
        expected,
      });
      return { ok: true };
    }, database);
  }
  if (input.action === "configure" || input.action === "disconnect") {
    let cancelledIds: string[] = [];
    const result = await transaction(async (db) => {
      await lockProjects(db);
      await authorizeAi(db, actor);
      const row = (
        await db.query<AiConnection>(
          selectPersonal + " AND provider=$2 FOR UPDATE",
          [actor, input.provider],
        )
      ).rows[0];
      if (!row) fail(404, "Collegamento AI non trovato.");
      if (!sameAiConnection(row, input))
        fail(409, "Il collegamento AI è cambiato. Aggiorna i dati.");
      if (input.action === "disconnect") {
        await db.query(
          "DELETE FROM forgia_ai_connection WHERE owner_id=$1 AND provider=$2",
          [actor, input.provider],
        );
        cancelledIds = (
          await db.query<{ id: string }>(
            "DELETE FROM forgia_ai_login WHERE owner_id=$1 AND provider=$2 RETURNING id",
            [actor, input.provider],
          )
        ).rows.map((r) => r.id);
      } else {
        if (
          !input.model.trim() ||
          !selectableAiModels({ ...row, model: input.model }).some(
            (m) => m.id === input.model,
          )
        )
          fail(400, "Scegli un modello disponibile.");
        const baseUrl =
          input.provider === "openai-compatible"
            ? normalizeBaseUrl(input.baseUrl ?? row.baseUrl)
            : row.baseUrl || "";
        if (input.isDefault)
          await db.query(
            "UPDATE forgia_ai_connection SET is_default=false,revision=revision+1 WHERE owner_id=$1 AND provider<>$2 AND is_default",
            [actor, input.provider],
          );
        await db.query(
          "UPDATE forgia_ai_connection SET model=$3,base_url=$4,is_default=$5,revision=revision+1 WHERE owner_id=$1 AND provider=$2",
          [actor, input.provider, input.model, baseUrl, input.isDefault],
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
    await Promise.all(
      cancelledIds.map((id) =>
        aiRuntime({ action: "cancel", id }, true).catch(() => {}),
      ),
    );
    return result;
  }
  const pending = await transaction(async (db) => {
    await authorizeAi(db, actor);
    const row = (
      await db.query<{ provider: AiConnection["provider"] }>(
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
    await aiRuntime(input, true).catch(() => {});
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
    const { credential, models } = internal;
    if (!credential || !models?.length)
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
      await storeConnection(db, actor, pending.provider, models, {
        credential,
      });
    }, database);
    await aiRuntime({ action: "cancel", id: input.id }, true).catch(() => {});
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
    await db.query<AiConnection>(
      selectPersonal + " AND is_default AND model<>''",
      [actor],
    )
  ).rows[0];
  if (!row)
    fail(
      409,
      "Collega il tuo account AI e scegli il modello predefinito in Integrazioni.",
    );
  return row;
}
type ConnectionVersion = Pick<AiSelection, "instanceId" | "revision">;

export function sameAiConnection(a: ConnectionVersion, b: ConnectionVersion) {
  return a.instanceId === b.instanceId && a.revision === b.revision;
}

export async function interviewAi(
  db: pg.PoolClient,
  actor: string,
  input: AiSelection,
) {
  await authorizeAi(db, actor);
  const row = (
    await db.query<AiConnection>(selectPersonal + " AND provider=$2", [
      actor,
      input.provider,
    ])
  ).rows[0];
  if (!row || !sameAiConnection(row, input))
    fail(409, "Il collegamento AI è cambiato. Aggiorna i dati.");
  if (!selectableAiModels(row).some((model) => model.id === input.model))
    fail(400, "Scegli un modello disponibile.");
  // Store only the model selection. Execution pins the connection separately.
  return {
    provider: input.provider,
    model: input.model,
    revision: input.revision,
  };
}
const apiKeyCredentialSchema = z.strictObject({
  type: z.literal("api_key"),
  apiKey: z.string().max(4096),
});

export async function acquireAi(
  actor: string,
  provider: string,
  targetDatabase?: ReturnType<typeof getDatabase>,
) {
  const database = targetDatabase ?? getDatabase();
  if (
    provider !== "openai-codex" &&
    provider !== "anthropic" &&
    provider !== "github-copilot"
  ) {
    return transaction(async (db) => {
      await lockProjects(db);
      await authorizeAi(db, actor);
      const personal = (
        await db.query<{
          encrypted: Buffer;
          instanceId: string;
          baseUrl: string;
          revision: number;
        }>(
          `SELECT credential_encrypted AS encrypted,connection_instance AS "instanceId",base_url AS "baseUrl",revision FROM forgia_ai_connection WHERE owner_id=$1 AND provider=$2`,
          [actor, provider],
        )
      ).rows[0];
      if (!personal) fail(409, "Collega il provider AI in Integrazioni.");
      const parsed = apiKeyCredentialSchema.parse(
        JSON.parse(
          decryptValue(
            personal.encrypted,
            "ai-credential",
            scope(actor, provider),
          ),
        ),
      );
      return {
        apiKey: parsed.apiKey,
        baseUrl: personal.baseUrl || undefined,
        credential: undefined,
        lease: "",
        revision: personal.revision,
        instanceId: personal.instanceId,
      };
    }, database);
  }
  const lease = randomUUID();
  let locked: {
    instanceId: string;
    credential: z.infer<typeof oauthCredentialSchema>;
    revision: number;
  } | null = null;
  // Lock only around OAuth token check/refresh so the same user can run parallel turns on distinct tickets.
  for (let attempt = 0; attempt < 50; attempt++) {
    locked = await transaction(async (db) => {
      await lockProjects(db);
      await authorizeAi(db, actor);
      const row = (
        await db.query<{
          encrypted: Buffer;
          instanceId: string;
          revision: number;
          busy: boolean;
        }>(
          `SELECT credential_encrypted AS encrypted,connection_instance AS "instanceId",revision,lease_until>now() AS busy FROM forgia_ai_connection WHERE owner_id=$1 AND provider=$2 FOR UPDATE`,
          [actor, provider],
        )
      ).rows[0];
      if (!row) fail(409, "Collega il tuo account AI in Integrazioni.");
      if (row.busy) return null;
      const credential = oauthCredentialSchema.parse(
        JSON.parse(
          decryptValue(row.encrypted, "ai-credential", scope(actor, provider)),
        ),
      );
      await db.query(
        "UPDATE forgia_ai_connection SET lease_id=$3,lease_until=now()+interval '60 seconds' WHERE owner_id=$1 AND provider=$2",
        [actor, provider, lease],
      );
      return { credential, revision: row.revision, instanceId: row.instanceId };
    }, database);
    if (locked) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!locked)
    fail(
      409,
      "Questo account AI sta aggiornando l’accesso. Riprova tra un attimo.",
    );
  try {
    const resolved = z
      .strictObject({ credential: oauthCredentialSchema })
      .parse(
        await aiRuntime({
          action: "resolve",
          provider,
          credential: locked.credential,
        }),
      );
    await transaction(async (db) => {
      await lockProjects(db);
      const updated = await db.query(
        "UPDATE forgia_ai_connection SET credential_encrypted=$4,lease_id=NULL,lease_until=NULL WHERE owner_id=$1 AND provider=$2 AND lease_id=$3 AND revision=$5",
        [
          actor,
          provider,
          lease,
          encryptValue(
            JSON.stringify(resolved.credential),
            "ai-credential",
            scope(actor, provider),
          ),
          locked.revision,
        ],
      );
      if (!updated.rowCount)
        fail(409, "Il collegamento AI è cambiato. Riprova l’intervista.");
    }, database);
    return {
      apiKey: "",
      baseUrl: undefined,
      credential: resolved.credential,
      lease: "",
      revision: locked.revision,
      instanceId: locked.instanceId,
    };
  } catch (error) {
    await releaseAi(actor, provider, lease, database).catch(() => undefined);
    throw error;
  }
}
export async function assertAiCurrent(
  db: pg.PoolClient,
  actor: string,
  provider: string,
  { lease, revision, instanceId }: ConnectionVersion & { lease: string },
) {
  await authorizeAi(db, actor);
  const row = (
    await db.query<{ leaseId: string | null }>(
      `SELECT lease_id AS "leaseId" FROM forgia_ai_connection WHERE owner_id=$1 AND provider=$2 AND revision=$3 AND connection_instance=$4`,
      [actor, provider, revision, instanceId],
    )
  ).rows[0];
  if (!row || (lease && row.leaseId !== lease))
    fail(409, "Il collegamento AI è cambiato. Riprova l’intervista.");
}
export async function releaseAi(
  actor: string,
  provider: string,
  lease: string,
  targetDatabase?: ReturnType<typeof getDatabase>,
) {
  if (!lease) return;
  await (targetDatabase ?? getDatabase()).query(
    "UPDATE forgia_ai_connection SET lease_id=NULL,lease_until=NULL WHERE owner_id=$1 AND provider=$2 AND lease_id=$3",
    [actor, provider, lease],
  );
}
