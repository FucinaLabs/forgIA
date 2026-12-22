// Independent, offline registration authority. Only the public directory is
// exported to the operational service. The administrator authenticates before
// issuing a single-use challenge for the exact keys and custody domain.
import { DatabaseSync } from "node:sqlite";
import { createPublicKey, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  application,
  binding,
  type Binding,
  type PublicKey,
  type Trust,
} from "../shared/schemas/gateway.ts";
import { ensure, sign, verify } from "./proofs.ts";

type Application = z.infer<typeof application>;
type Approval = {
  admin: string;
  verifiedAt: number;
  mfa: boolean;
  scope: string;
  organization: string;
  allowReplacement: boolean;
};
function authorize(approval: Approval, domain: string, organization: string) {
  const age = Date.now() - approval.verifiedAt;
  ensure(
    approval.admin &&
      approval.scope === domain &&
      approval.organization === organization &&
      approval.mfa &&
      age >= 0 &&
      age < 300000,
  );
}

export function registrar(file: string, key: CryptoKey, root: PublicKey) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS directory (domain TEXT PRIMARY KEY,organization TEXT NOT NULL,epoch INTEGER NOT NULL,record TEXT,signature TEXT);
 CREATE TABLE IF NOT EXISTS used_keys(public_der BLOB PRIMARY KEY NOT NULL);
 CREATE TABLE IF NOT EXISTS pending(domain TEXT PRIMARY KEY, request TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS audit(domain TEXT, epoch INTEGER,actor TEXT,action TEXT,at INTEGER);`);
  function current(domain: string) {
    const row = db
      .prepare("SELECT organization,epoch,record FROM directory WHERE domain=?")
      .get(domain);
    return {
      organization: row?.organization,
      epoch: Number(row?.epoch ?? 0),
      grant: row?.record
        ? binding.parse(JSON.parse(String(row.record)))
        : undefined,
    };
  }
  function commit(
    domain: string,
    epoch: number,
    actor: string,
    action: string,
    request?: Application,
    signature?: string,
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      ensure(current(domain).epoch === epoch - 1);
      const pending = db
        .prepare("DELETE FROM pending WHERE domain=? AND request=?")
        .run(domain, JSON.stringify(request) ?? "");
      if (request) ensure(pending.changes === 1 && request.until > Date.now());
      db.prepare("DELETE FROM pending WHERE domain=?").run(domain);
      // Keep public key history even after replacement and revocation. A
      // second domain or role must never inherit an existing private key.
      if (request) {
        const claim = db.prepare("INSERT INTO used_keys VALUES(?)");
        for (const key of [request.grant.signing, request.grant.transport]) {
          claim.run(
            createPublicKey({ key, format: "jwk" }).export({
              format: "der",
              type: "spki",
            }),
          );
        }
      }
      db.prepare("INSERT OR REPLACE INTO directory VALUES(?,?,?,?,?)").run(
        domain,
        request?.grant.organization ?? String(current(domain).organization),
        epoch,
        request ? JSON.stringify(request.grant) : null,
        signature ?? null,
      );
      db.prepare("INSERT INTO audit VALUES(?,?,?,?,?)").run(
        domain,
        epoch,
        actor,
        action,
        Date.now(),
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    begin(admin: Approval, action: Application["action"], proposal: Binding) {
      const grant = binding.parse(proposal);
      authorize(admin, grant.domain, grant.organization);
      const old = current(grant.domain);
      ensure(grant.expires > Date.now() && grant.epoch === old.epoch + 1);
      ensure(JSON.stringify(grant.signing) !== JSON.stringify(grant.transport));
      ensure(!old.epoch || old.organization === grant.organization);
      if (old.grant)
        ensure(
          JSON.stringify(old.grant.signing) !== JSON.stringify(grant.signing) &&
            JSON.stringify(old.grant.transport) !==
              JSON.stringify(grant.transport),
        );
      if (action === "register") ensure(!old.epoch);
      if (action === "rotate")
        ensure(
          old.grant?.gateway === grant.gateway &&
            old.grant.organization === grant.organization &&
            old.grant.expires > Date.now(),
        );
      if (action === "replace") ensure(old.epoch && admin.allowReplacement);
      const req = application.parse({
        action,
        grant,
        nonce: randomUUID(),
        until: Date.now() + 120000,
      });
      db.prepare("INSERT OR REPLACE INTO pending VALUES(?,?)").run(
        grant.domain,
        JSON.stringify(req),
      );
      return req;
    },
    async approve(
      admin: Approval,
      request: Application,
      proof: string,
      continuity?: string,
    ) {
      const req = application.parse(request);
      const { grant, action } = req;
      authorize(admin, grant.domain, grant.organization);
      const signed = await verify(
        grant.signing,
        "forgia-registration",
        proof,
        application,
      );
      ensure(JSON.stringify(signed) === JSON.stringify(req));
      if (action === "replace") ensure(admin.allowReplacement);
      if (action === "rotate") {
        const old = current(grant.domain).grant;
        ensure(old && continuity && old.expires > Date.now());
        const prior = await verify(
          old.signing,
          "forgia-continuity",
          continuity,
          application,
        );
        ensure(JSON.stringify(prior) === JSON.stringify(req));
      }
      const signature = await sign(key, "forgia-binding", grant);
      await verify(root, "forgia-binding", signature, binding);
      commit(grant.domain, grant.epoch, admin.admin, action, req, signature);
    },
    revoke(admin: Approval, domain: string) {
      const old = current(domain);
      ensure(old.grant);
      authorize(admin, domain, old.grant.organization);
      commit(domain, old.epoch + 1, admin.admin, "revoke");
    },
    directory(): Trust {
      return {
        root,
        grants: db
          .prepare(
            "SELECT signature FROM directory WHERE signature IS NOT NULL",
          )
          .all()
          .map((row) => String(row.signature)),
      };
    },
    close: () => db.close(),
  };
}
