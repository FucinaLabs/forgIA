import type { z } from "zod";
import type pg from "pg";
import { randomBytes, randomUUID } from "node:crypto";
import { rename, writeFile } from "node:fs/promises";
import type { runnerAdminCommand } from "../../../shared/schemas/runner";
import { auditInstallation, fail, digest } from "../../lib/security";
import { getRootDatabase, transaction } from "../../lib/database";
import { ProtocolError, normalizeKey, type Authority } from "./authority";
import { timing } from "./config";

type Admin = z.infer<typeof runnerAdminCommand>;
export type Mode = typeof timing.mode;
const token = () => randomBytes(32).toString("base64url");
const lifetime = "interval '10 minutes'";

async function issueInvite(
  db: pg.PoolClient,
  name: string,
  org: string | null,
  bootstrap = false,
) {
  const value = token(),
    id = randomUUID();
  await db.query(
    `INSERT INTO public.forgia_runner(id,name,organization_id,bootstrap,invite_hash,invite_until)
 VALUES($1,$2,$3,$4,$5,clock_timestamp()+${lifetime})`,
    [id, name, org, bootstrap, digest(value)],
  );
  return { runnerId: id, token: value };
}

// No implicit tenant authorization, even on first installation.
export async function provisionBootstrap(
  dir: string,
  ca: string,
  origin: string,
) {
  return transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481517)");
    const row = (
      await db.query(
        "SELECT id,revoked_at,fingerprint,invite_until>clock_timestamp() AS fresh FROM public.forgia_runner WHERE bootstrap FOR UPDATE",
      )
    ).rows[0];
    if (row && (row.revoked_at || row.fingerprint || row.fresh)) return;
    const value = row
      ? token()
      : (await issueInvite(db, "Compose", null, true)).token;
    if (row)
      await db.query(
        `UPDATE public.forgia_runner SET invite_hash=$1,invite_until=clock_timestamp()+${lifetime} WHERE id=$2`,
        [digest(value), row.id],
      );
    const tmp = dir + "/.bootstrap-" + randomUUID();
    await writeFile(
      tmp,
      JSON.stringify({ token: value, ca, origins: [origin] }),
      { mode: 0o600, flag: "wx" },
    );
    await rename(tmp, dir + "/bootstrap.json");
  }, getRootDatabase());
}

export async function manage(
  actor: string,
  org: string,
  command: Admin,
  mode: Mode,
  ca?: string,
) {
  return transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481501)");
    const admin = (
      await db.query(
        `SELECT u."isAdmin" AS global FROM public."user" u WHERE id=$1 AND u."twoFactorEnabled"
 AND (u."isAdmin" OR EXISTS(SELECT 1 FROM public.forgia_organization_member m WHERE m.person_id=u.id AND m.organization_id=$2 AND m.is_admin))
 AND EXISTS(SELECT FROM public.forgia_serving_organization WHERE id=$2)`,
        [actor, org],
      )
    ).rows[0];
    if (!admin) fail(403, "Operazione non autorizzata.");
    const shared = admin.global && mode === "self-hosted";
    if (command.action === "list")
      return {
        nodes: (
          await db.query(
            `SELECT r.id,r.name,r.organization_id,r.version,r.last_seen,r.draining,r.revoked_at,r.expires_at,
 r.interview,r.implementation,coalesce(b.enabled,false) AS enabled,
 r.available,coalesce(r.expires_at>now() AND r.revoked_at IS NULL AND r.last_seen>now()-$3*interval '1 millisecond',false) AS online
 FROM public.forgia_runner r LEFT JOIN public.forgia_runner_binding b ON b.runner_id=r.id AND b.organization_id=$1
 WHERE r.organization_id=$1 OR ($2 AND r.organization_id IS NULL) ORDER BY r.name,r.id`,
            [org, shared, timing.renewMs * 2],
          )
        ).rows,
      };
    if (!ca || mode === "off") fail(409, "Operazione non disponibile.");
    if (command.action === "invite") {
      if (command.installation && !shared)
        fail(403, "Operazione non autorizzata.");
      const invite = await issueInvite(
        db,
        command.name,
        command.installation ? null : org,
      );
      await auditInstallation(db, actor, "runner.invite", invite.runnerId);
      return { ...invite, ca };
    }
    const id = command.runnerId;
    const node = await db.query(
      "SELECT id FROM public.forgia_runner WHERE id=$1 AND (organization_id=$2 OR ($3 AND organization_id IS NULL)) AND revoked_at IS NULL FOR UPDATE",
      [id, org, shared],
    );
    if (!node.rowCount) fail(404, "Risorsa non trovata.");
    if (command.action === "authorize") {
      await db.query(
        `INSERT INTO public.forgia_runner_binding(runner_id,organization_id,enabled) VALUES($1,$2,$3)
 ON CONFLICT(organization_id,runner_id) DO UPDATE SET enabled=excluded.enabled,authorized_at=CASE WHEN NOT forgia_runner_binding.enabled THEN clock_timestamp() ELSE forgia_runner_binding.authorized_at END`,
        [id, org, command.enabled],
      );
    } else if (command.action === "drain") {
      await db.query(
        "UPDATE public.forgia_runner SET draining=$2 WHERE id=$1",
        [id, command.draining],
      );
    } else {
      await db.query(
        "UPDATE public.forgia_runner SET revoked_at=clock_timestamp(),available=false,invite_hash=NULL,next_fingerprint=NULL WHERE id=$1",
        [id],
      );
      await db.query(
        "UPDATE public.forgia_runner_binding SET enabled=false WHERE runner_id=$1",
        [id],
      );
    }
    await auditInstallation(db, actor, "runner." + command.action, id);
    return { runnerId: id };
  }, getRootDatabase());
}

export async function enroll(
  ca: Authority,
  value: string,
  pem: string,
  mode: Mode,
) {
  const key = normalizeKey(pem),
    hash = digest(key),
    invite = digest(value);
  const params = [invite, hash, mode === "self-hosted"];
  const eligible = `invite_hash=$1 AND invite_until>clock_timestamp() AND revoked_at IS NULL
 AND (key_hash IS NULL OR key_hash=$2) AND (organization_id IS NOT NULL OR $3)`;
  const pool = getRootDatabase();
  const runner = (
    await pool.query(
      `SELECT id,certificate FROM public.forgia_runner WHERE ${eligible}`,
      params,
    )
  ).rows[0];
  if (!runner) throw new ProtocolError();
  // Only the same public key can recover the public receipt, never another private key.
  if (runner.certificate)
    return { id: runner.id, certificate: runner.certificate };
  const signed = await ca.client(runner.id, key);
  const row = (
    await pool.query(
      `UPDATE public.forgia_runner SET key_hash=$2,certificate=coalesce(certificate,$4),
 fingerprint=coalesce(fingerprint,$5),expires_at=coalesce(expires_at,$6)
 WHERE ${eligible} RETURNING id,certificate`,
      [...params, signed.cert, signed.fingerprint, signed.expires],
    )
  ).rows[0];
  if (!row) throw new ProtocolError();
  return row;
}

export async function identify(fingerprint: string, mode: Mode) {
  const row = (
    await getRootDatabase().query<{
      id: string;
      draining: boolean;
      available: boolean;
    }>(
      `SELECT id,draining,available FROM public.forgia_runner
 WHERE fingerprint=$1 AND expires_at>clock_timestamp() AND revoked_at IS NULL AND (organization_id IS NOT NULL OR $2)`,
      [fingerprint, mode === "self-hosted"],
    )
  ).rows[0];
  if (!row) throw new ProtocolError();
  return { ...row, fingerprint };
}
export type Peer = Awaited<ReturnType<typeof identify>>;
export async function rotate(ca: Authority, node: Peer, pem: string) {
  const key = normalizeKey(pem),
    hash = digest(key);
  const db = getRootDatabase();
  const current = (
    await db.query(
      "SELECT key_hash,next_key_hash,next_certificate,next_until>clock_timestamp() AS pending FROM public.forgia_runner WHERE fingerprint=$1 AND revoked_at IS NULL",
      [node.fingerprint],
    )
  ).rows[0];
  if (!current || current.key_hash === hash) throw new ProtocolError();
  if (current.pending && current.next_key_hash === hash)
    return { certificate: current.next_certificate };
  const signed = await ca.client(node.id, key);
  const result = await db.query(
    `UPDATE public.forgia_runner SET next_key_hash=$2,next_certificate=$3,next_fingerprint=$4,next_until=clock_timestamp()+interval '5 minutes'
 WHERE fingerprint=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp() AND (next_until IS NULL OR next_until<clock_timestamp())`,
    [node.fingerprint, hash, signed.cert, signed.fingerprint],
  );
  if (!result.rowCount) throw new ProtocolError(409);
  return { certificate: signed.cert };
}
export async function activate(fingerprint: string, expires: Date, mode: Mode) {
  const result = await getRootDatabase().query(
    `UPDATE public.forgia_runner SET certificate=next_certificate,key_hash=next_key_hash,
 fingerprint=next_fingerprint,expires_at=$2,next_certificate=NULL,next_key_hash=NULL,next_fingerprint=NULL,next_until=NULL,invite_hash=NULL
 WHERE next_fingerprint=$1 AND next_until>clock_timestamp() AND revoked_at IS NULL AND expires_at>clock_timestamp()
 AND (organization_id IS NOT NULL OR $3) RETURNING id`,
    [fingerprint, expires, mode === "self-hosted"],
  );
  return { id: result.rows[0]?.id ?? (await identify(fingerprint, mode)).id };
}
