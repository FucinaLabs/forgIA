import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { CompactEncrypt, compactDecrypt } from "jose";
import { z } from "zod";
import {
  intent,
  signed,
  type Intent,
  type Binding,
} from "../shared/schemas/gateway.ts";
import { bytes, decode, ensure } from "./proofs.ts";

const record = z.strictObject({
  intent,
  credential: z.json().nullable(),
  fingerprint: z.string(),
  receipt: signed,
});
const state = z.strictObject({
  domain: z.uuid(),
  organization: z.uuid(),
  head: z.uuid(),
  records: z.array(record),
});
type Snapshot = z.infer<typeof state>;
type Entry = z.infer<typeof record>;
type Owner = Pick<Binding, "domain" | "organization">;
type Seal = "forgia-store" | "forgia-backup";

// Independent per-domain customer KEKs, never supplied by Web. A fresh CEK
// encrypts each snapshot. SQLite only sees opaque ciphertext and a CAS marker.
async function seal(data: Snapshot, key: Uint8Array, typ: Seal) {
  const plaintext = bytes(data);
  try {
    return await new CompactEncrypt(plaintext)
      .setProtectedHeader({ alg: "A256KW", enc: "A256GCM", typ })
      .encrypt(key);
  } finally {
    plaintext.fill(0);
  }
}
async function open(
  data: string,
  key: Uint8Array,
  typ: Seal,
  owner: Owner,
  head: string,
) {
  const result = await compactDecrypt(data, key, {
    keyManagementAlgorithms: ["A256KW"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  try {
    ensure(result.protectedHeader.typ === typ);
    const clear = state.parse(decode(result.plaintext));
    ensure(
      clear.domain === owner.domain &&
        clear.organization === owner.organization &&
        clear.head === head,
    );
    return clear;
  } finally {
    result.plaintext.fill(0);
  }
}
function locate(data: Snapshot, request: Intent) {
  ensure(
    request.domain === data.domain &&
      request.organization === data.organization,
  );
  const prior = data.records.find(
    (r) => r.intent.connection === request.connection,
  );
  if (prior) {
    const saved = prior.intent;
    ensure(
      saved.actor === request.actor &&
        saved.connector === request.connector &&
        saved.destination === request.destination &&
        saved.version === request.version,
    );
  }
  return prior;
}

export function custody(path: string, owner: Owner, master: Uint8Array) {
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS vault(id INTEGER PRIMARY KEY CHECK(id=1),head TEXT NOT NULL,body TEXT NOT NULL)",
  );
  let key = new Uint8Array(master);
  const current = () =>
    db.prepare("SELECT head,body FROM vault WHERE id=1").get();
  async function read() {
    const row = current();
    ensure(row);
    return open(String(row.body), key, "forgia-store", owner, String(row.head));
  }
  async function write(old: string | null, data: Snapshot, nextKey = key) {
    const next = state.parse({ ...data, head: randomUUID() });
    const body = await seal(next, nextKey, "forgia-store");
    const result =
      old === null
        ? db.prepare("INSERT INTO vault VALUES(1,?,?)").run(next.head, body)
        : db
            .prepare("UPDATE vault SET head=?,body=? WHERE id=1 AND head=?")
            .run(next.head, body, old);
    ensure(result.changes === 1);
    return next.head;
  }
  return {
    initialize: () =>
      write(null, {
        organization: owner.organization,
        domain: owner.domain,
        head: randomUUID(),
        records: [],
      }),
    async validateStored(
      request: Intent,
      check: (value: unknown) => Promise<boolean>,
    ) {
      const entry = locate(await read(), request);
      ensure(
        entry &&
          entry.credential != null &&
          entry.intent.revision + 1 === request.revision,
      );
      return check(entry.credential);
    },
    async inspect(request: Intent) {
      const snapshot = await read();
      const entry = locate(snapshot, request);
      return {
        revision: entry ? entry.intent.revision + 1 : 0,
        active: entry?.credential != null,
        hash: entry?.fingerprint,
        receipt: entry?.receipt,
        requestId: entry?.intent.requestId,
      };
    },
    async commit(next: Entry) {
      const data = await read();
      const entry = locate(data, next.intent);
      ensure((entry ? entry.intent.revision + 1 : 0) === next.intent.revision);
      ensure(
        !data.records.some((r) => r.intent.requestId === next.intent.requestId),
      );
      ensure(
        next.intent.operation === "put"
          ? next.credential != null
          : entry?.credential != null && next.credential === null,
      );
      if (entry) data.records[data.records.indexOf(entry)] = next;
      else data.records.push(next);
      return write(data.head, data);
    },
    async rotate(nextKey: Uint8Array) {
      const snapshot = await read();
      const replacement = new Uint8Array(nextKey);
      ensure(!key.every((b, i) => replacement[i] === b));
      const head = await write(snapshot.head, snapshot, replacement);
      key.fill(0);
      key = replacement;
      return head;
    },
    async backup(recovery: Uint8Array) {
      ensure(!key.every((b, i) => recovery[i] === b));
      const data = await read();
      return {
        head: data.head,
        archive: await seal(data, recovery, "forgia-backup"),
      };
    },
    // The last committed head comes from a separately protected customer
    // checkpoint, never from the archive itself. Restore into an empty store.
    async restore(
      archive: string,
      recovery: Uint8Array,
      latestTrustedHead: string,
    ) {
      ensure(!current());
      return write(
        null,
        await open(
          archive,
          recovery,
          "forgia-backup",
          owner,
          latestTrustedHead,
        ),
      );
    },
    async authenticate() {
      await read();
    },
    head() {
      const row = current();
      ensure(row);
      return String(row.head);
    },
    close() {
      db.close();
      key.fill(0);
    },
  };
}
export type Custody = ReturnType<typeof custody>;
