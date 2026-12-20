// Offline only. No provider, Git remote or worker connections are made.
import pg from "pg";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  open,
  stat,
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { join, dirname, resolve, relative } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";
import { loginVerifier } from "../server/lib/tenant-login.ts";

const [mode, id, file] = process.argv.slice(2);
const url = process.env.FORGIA_MAINTENANCE_URL;
const base = process.env.FORGIA_OFFLINE_ROOT;
const key = process.env.FORGIA_ARCHIVE_KEY;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
if (
  !["export", "restore", "retire"].includes(mode) ||
  !file ||
  !uuid.test(id) ||
  !url ||
  !base ||
  !key ||
  !/^[a-f0-9]{64}$/.test(key) ||
  process.env.FORGIA_OFFLINE_CONFIRM !== id
)
  throw Error(
    "Supply mode, organization UUID, archive, offline credentials and matching confirmation",
  );
const root = resolve(base);
if (!(await lstat(root)).isDirectory()) throw Error("Invalid volume root");
if (!relative(root, resolve(file)).startsWith("../") || root === "/")
  throw Error("Archive must be outside the volume root");
const defaults = id === "00000000-0000-4000-8000-000000000001";
const schema = defaults
  ? "organization_default"
  : "organization_" + id.replaceAll("-", "");
const db = new pg.Client({ connectionString: url });
const shared = [
  "forgia_organization_member",
  "forgia_repository_key",
  "forgia_implementation_job",
  "forgia_impersonation_action",
  "forgia_diagnostic",
  "forgia_runtime_turn_metric",
];
const directories = [
  "files/logos",
  "files/interviews",
  "files/implementations",
  "files/impl-git",
  "repos",
  "workspaces",
];
const sessions = [
  [
    "pi-sessions",
    "SELECT id FROM forgia_interview UNION SELECT interview_id FROM forgia_interview_session_cleanup",
  ],
  [
    "impl-sessions",
    "SELECT id FROM forgia_implementation UNION SELECT implementation_id FROM forgia_implementation_cleanup",
  ],
];
const sql = async (q, args) => (await db.query(q, args)).rows;
const identifier = (name) => {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw Error("Invalid identifier");
  return '"' + name + '"';
};
async function exists(path) {
  try {
    return await lstat(path);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
async function tables() {
  const graph = await sql(
    `SELECT t.relname AS name,array_remove(array_agg(p.relname::text),null) AS refs
 FROM pg_class t LEFT JOIN pg_constraint c ON c.conrelid=t.oid AND c.contype='f'
 LEFT JOIN pg_class p ON p.oid=c.confrelid AND p.relnamespace=t.relnamespace
 WHERE t.relnamespace=$1::regnamespace AND t.relkind='r' AND t.relname<>'forgia_migration'
 GROUP BY t.relname ORDER BY t.relname`,
    [schema],
  );
  const sorted = [];
  while (graph.length) {
    const i = graph.findIndex((t) =>
      t.refs.every((name) => sorted.includes(name)),
    );
    if (i < 0) throw Error("Cyclic foreign keys require a new archive version");
    sorted.push(graph.splice(i, 1)[0].name);
  }
  return sorted;
}
async function ownedPaths() {
  const list = directories.map((p) => p + "/" + id);
  for (const [folder, q] of sessions) {
    const ids = (await sql(q)).map((r) => r.id);
    if (!ids.length) continue;
    for (const { schema_name: other } of await sql(
      "SELECT schema_name FROM public.forgia_organization WHERE id<>$1",
      [id],
    )) {
      const query = q.replaceAll(
        "FROM forgia_",
        `FROM ${identifier(other)}.forgia_`,
      );
      if (
        (
          await sql(
            "SELECT 1 FROM (" + query + ") a WHERE id=ANY($1::uuid[]) LIMIT 1",
            [ids],
          )
        ).length
      )
        throw Error("Session collision");
    }
    for (const value of ids) list.push(folder + "/" + value);
  }
  return list;
}
async function identities() {
  const refs = await sql(
    `SELECT t.relname AS name,a.attname AS col
 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
 JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=c.conkey[1]
 WHERE c.contype='f' AND c.confrelid='public."user"'::regclass AND t.relnamespace=$1::regnamespace`,
    [schema],
  );
  const sources = refs.map(
    (r) => "SELECT " + identifier(r.col) + " FROM " + identifier(r.name),
  );
  sources.push(
    "SELECT person_id FROM public.forgia_organization_member WHERE organization_id=$1",
    "SELECT owner_id FROM public.forgia_implementation_job WHERE organization_id=$1",
    "SELECT actor_id FROM public.forgia_impersonation_action WHERE organization_id=$1",
    "SELECT target_id FROM public.forgia_impersonation_action WHERE organization_id=$1",
  );
  return sql(
    'SELECT id,email,"isAdmin" FROM public."user" WHERE id IN (' +
      sources.join(" UNION ") +
      ") ORDER BY id",
    [id],
  );
}
const line = (value) => JSON.stringify(value) + "\n";
async function* tree(path) {
  const item = join(root, path);
  const info = await exists(item);
  if (!info) return;
  if (info.isDirectory()) {
    yield line({ directory: path });
    for (const child of await readdir(item)) yield* tree(path + "/" + child);
  } else if (info.isFile()) {
    yield line({ file: path, mode: info.mode & 0o777 });
    for await (const chunk of createReadStream(item))
      yield line({ chunk: chunk.toString("base64") });
    yield line({ end: true });
  } else throw Error("Special files and symlinks are not supported");
}
async function* records(organization, tables, paths) {
  yield line({
    format: 1,
    step: (
      await sql(
        "SELECT last_value FROM public.forgia_implementation_step_identity",
      )
    )[0].last_value,
    organization,
    identities: await identities(),
    paths,
    tables,
    cluster: (await sql("SELECT system_identifier FROM pg_control_system()"))[0]
      .system_identifier,
  });
  for (const name of [...shared, ...tables]) {
    const qualified =
      (shared.includes(name) ? "public." : "") + identifier(name);
    yield line({ table: name });
    const where = shared.includes(name) ? " WHERE organization_id=$1" : "";
    await db.query(
      "DECLARE tenant_cursor NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS body FROM " +
        qualified +
        " t" +
        where,
      where ? [id] : [],
    );
    for (;;) {
      const rows = await sql("FETCH 32 FROM tenant_cursor");
      if (!rows.length) break;
      for (const row of rows) yield line({ row: row.body });
    }
    await db.query("CLOSE tenant_cursor");
  }
  for (const path of paths) yield* tree(path);
}
async function backup(organization, tables, paths) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  const out = await open(file, "wx", 0o600);
  try {
    await out.writeFile(iv);
    await pipeline(
      records(organization, tables, paths),
      cipher,
      new Writable({
        write(chunk, _encoding, done) {
          out.writeFile(chunk).then(() => done(), done);
        },
      }),
    );
    await out.writeFile(cipher.getAuthTag());
    await out.sync();
  } finally {
    await out.close();
  }
}
async function decrypt() {
  const { size } = await stat(file);
  if (size < 29) throw Error("Incomplete archive");
  const handle = await open(file, "r");
  const iv = Buffer.alloc(12),
    tag = Buffer.alloc(16);
  try {
    await handle.read(iv, 0, 12, 0);
    await handle.read(tag, 0, 16, size - 16);
  } finally {
    await handle.close();
  }
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  decipher.setAuthTag(tag);
  const input = createReadStream(file, { start: 12, end: size - 17 });
  input.on("error", (error) => decipher.destroy(error));
  return input.pipe(decipher);
}
async function verify() {
  for await (const _ of await decrypt()) {
    /* authenticate before processing */
  }
}
async function remove(owned) {
  if (defaults) throw Error("The bootstrap organization is required");
  for (const name of [
    "forgia_impersonation_preview",
    "forgia_implementation_step_cleanup",
    ...shared.slice().reverse(),
  ])
    await db.query(
      "DELETE FROM public." + identifier(name) + " WHERE organization_id=$1",
      [id],
    );
  // RESTRICT also protects views and constraints outside the organization.
  for (const [kind, query] of [
    [
      "VIEW",
      "SELECT relname AS name FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind='v'",
    ],
    [
      "TABLE",
      "SELECT relname AS name FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind='r'",
    ],
    [
      "FUNCTION",
      "SELECT proname AS name FROM pg_proc WHERE pronamespace=$1::regnamespace",
    ],
  ]) {
    const objects = (await sql(query, [schema])).map(
      ({ name }) => identifier(schema) + "." + identifier(name),
    );
    if (objects.length)
      await db.query("DROP " + kind + " " + objects.join(",") + " RESTRICT");
  }
  await db.query("DROP SCHEMA " + identifier(schema) + " RESTRICT");
  await db.query("DELETE FROM public.forgia_organization WHERE id=$1", [id]);
  await db.query(
    "DROP ROLE " + identifier("forgia_org_" + id.replaceAll("-", "")),
  );
  await db.query("COMMIT");
  try {
    for (const path of owned)
      await rm(join(root, path), { recursive: true, force: true });
  } catch (error) {
    console.error(
      "Database retirement committed. Review remaining offline files before restarting.",
    );
    throw error;
  }
}
async function restore(existing) {
  await verify();
  let header,
    table,
    handle,
    paths = [],
    expected = [],
    mode;
  const stage = ".restore-" + randomBytes(12).toString("hex");
  const staged = join(root, stage);
  const moved = [];
  let committing = false;
  try {
    for await (const text of createInterface({
      input: await decrypt(),
      crlfDelay: Infinity,
    })) {
      const entry = JSON.parse(text);
      if (!header) {
        header = entry;
        const org = header.organization;
        if (
          header.format !== 1 ||
          org.id !== id ||
          org.schema_name !== schema ||
          header.cluster ===
            (await sql("SELECT system_identifier FROM pg_control_system()"))[0]
              .system_identifier
        )
          throw Error("Restore requires a separate compatible cluster");
        for (const person of header.identities) {
          if (
            !(
              await sql(
                'SELECT 1 FROM public."user" WHERE id=$1 AND email=$2 AND "isAdmin"=$3',
                [person.id, person.email, person.isAdmin],
              )
            ).length
          )
            throw Error("Missing or conflicting identity");
        }
        if (defaults) {
          if (!existing || (await sql("SELECT 1 FROM forgia_instance")).length)
            throw Error("Destination is not empty");
        } else {
          if (existing) throw Error("Destination already exists");
          const actor = process.env.FORGIA_RESTORE_ADMIN;
          if (!actor) throw Error("Missing destination administrator");
          await db.query("SELECT public.forgia_provision($1,$2,'',$3,$4)", [
            id,
            org.display_name,
            loginVerifier(id, process.env.FORGIA_DB_APP_PASSWORD),
            actor,
          ]);
        }
        if (
          !(
            await sql(
              "SELECT 1 FROM public.forgia_organization WHERE id=$1 AND schema_version=$2 AND migration_state='ready' AND database_key='local'",
              [id, org.schema_version],
            )
          ).length
        )
          throw Error("Schema version mismatch");
        const local = await tables();
        if (JSON.stringify(local) !== JSON.stringify(header.tables))
          throw Error("Table inventory mismatch");
        expected = [...shared, ...local];
        await db.query("TRUNCATE " + local.map(identifier).join(","));
        if (defaults)
          await db.query(
            "DELETE FROM public.forgia_organization_member WHERE organization_id=$1",
            [id],
          );
        paths = header.paths;
        for (const path of paths) {
          if (
            !directories.some((p) => path === p + "/" + id) &&
            !sessions.some(
              ([folder]) =>
                path.startsWith(folder + "/") &&
                uuid.test(path.slice(folder.length + 1)),
            )
          )
            throw Error("Unexpected volume");
          if (await exists(join(root, path)))
            throw Error("Destination files already exist");
        }
        await mkdir(staged, { mode: 0o700 });
      } else if (entry.table) {
        if (expected.shift() !== entry.table)
          throw Error("Invalid table order");
        table =
          (shared.includes(entry.table) ? "public." : "") +
          identifier(entry.table);
      } else if (entry.row) {
        if (
          table.startsWith("public.") &&
          JSON.parse(entry.row).organization_id !== id
        )
          throw Error("Invalid shared scope");
        await db.query(
          "INSERT INTO " +
            table +
            " OVERRIDING SYSTEM VALUE SELECT * FROM json_populate_record(NULL::" +
            table +
            ",$1::json)",
          [entry.row],
        );
      } else if (entry.directory || entry.file) {
        const path = entry.directory || entry.file;
        if (
          path
            .split("/")
            .some((part) => !part || part === ".." || part === ".") ||
          !paths.some((p) => path === p || path.startsWith(p + "/"))
        )
          throw Error("Invalid archive path");
        const target = join(staged, path);
        await mkdir(entry.directory ? target : dirname(target), {
          recursive: true,
          mode: 0o700,
        });
        if (entry.file) {
          handle = await open(target, "wx", 0o600);
          mode = entry.mode;
        }
      } else if (entry.chunk) {
        await handle.writeFile(Buffer.from(entry.chunk, "base64"));
      } else if (entry.end) {
        await handle.chmod(mode & 0o777);
        await handle.close();
        handle = null;
      } else throw Error("Unknown archive entry");
    }
    if (
      !header ||
      handle ||
      expected.length ||
      JSON.stringify((await ownedPaths()).sort()) !==
        JSON.stringify(paths.sort())
    )
      throw Error("Invalid archive inventory");
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='cancelled',lease_token=NULL,lease_expires_at=NULL,worker_id=NULL,finished_at=now() WHERE organization_id=$1 AND state IN ('queued','running')",
      [id],
    );
    await db.query(`UPDATE forgia_implementation SET state=CASE WHEN state='pushing' THEN 'uncertain' ELSE 'paused' END WHERE state IN ('running','queued','pushing');
 UPDATE forgia_implementation_repo SET push_state='uncertain' WHERE push_state='pushing';
 UPDATE forgia_interview SET state='uncertain' WHERE state IN ('running','publishing');
 UPDATE forgia_invitation SET revoked_at=now() WHERE accepted_at IS NULL AND revoked_at IS NULL;`);
    await db.query(
      "SELECT setval('public.forgia_implementation_step_identity',greatest(last_value,$1)) FROM public.forgia_implementation_step_identity",
      [header.step],
    );
    for (const seq of await sql(
      `SELECT t.relname AS name,a.attname AS column,pg_get_serial_sequence(t.oid::regclass::text,a.attname) AS seq FROM pg_attribute a JOIN pg_class t ON t.oid=a.attrelid WHERE (t.relnamespace=$1::regnamespace OR (t.relnamespace='public'::regnamespace AND t.relname=ANY($2))) AND a.attidentity<>''`,
      [schema, shared],
    )) {
      await db.query(
        "SELECT setval($1,greatest(coalesce(max(" +
          identifier(seq.column) +
          "),1),nextval($1))) FROM " +
          (shared.includes(seq.name) ? "public." : "") +
          identifier(seq.name),
        [seq.seq],
      );
    }
    for (const path of paths) {
      if (!(await exists(join(staged, path)))) continue;
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await rename(join(staged, path), target);
      moved.push(target);
    }
    committing = true;
    await db.query("COMMIT");
  } catch (error) {
    if (!committing)
      for (const path of moved)
        await rm(path, { recursive: true, force: true });
    else console.error("Verify commit and files before retrying");
    throw error;
  } finally {
    await handle?.close();
    await rm(staged, { recursive: true, force: true });
  }
}

await db.connect();
try {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  await db.query("SELECT pg_advisory_xact_lock(50481514)");
  if (
    (
      await sql(
        "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()",
      )
    ).length
  )
    throw Error("Stop all other database clients first");
  for (const top of [
    "files",
    "workspaces",
    "repos",
    "pi-sessions",
    "impl-sessions",
    ...directories,
  ]) {
    const info = await exists(join(root, top));
    if ((!info && !top.startsWith("files/")) || (info && !info.isDirectory()))
      throw Error("Missing or unsafe volume");
  }
  const org = (
    await sql(
      "SELECT id,schema_name,display_name,schema_version FROM public.forgia_organization WHERE id=$1 AND migration_state='ready' AND database_key='local'",
      [id],
    )
  )[0];
  await db.query("SET LOCAL search_path TO " + identifier(schema));
  if (mode === "restore") await restore(org);
  else {
    if (org?.schema_name !== schema) throw Error("Unknown organization");
    if (
      (
        await sql(
          "SELECT 1 FROM public.forgia_role_preview WHERE organization_id=$1",
          [id],
        )
      ).length
    )
      throw Error("End role previews first");
    const owned = await ownedPaths();
    await backup(org, await tables(), owned);
    await verify();
    if (mode === "retire") await remove(owned);
    else await db.query("COMMIT");
  }
  console.log(mode, "complete", id);
} catch (error) {
  if (error.code) console.error("Offline operation failed", error.code);
  else console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
