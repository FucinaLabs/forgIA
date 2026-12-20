import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { loginVerifier } from "../../server/lib/tenant-login.ts";

const secret = () => randomBytes(32).toString("hex");
export const appSecret = secret();
const admin = secret(),
  migrator = secret(),
  scheduler = secret();
const image =
  "postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7";
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 120000 }).trim();

export async function cluster(work, measureQueries = false) {
  const container = docker(
    "run",
    "--rm",
    "-d",
    "--cpus=2",
    "--memory=1g",
    "--shm-size=128m",
    "-e",
    "POSTGRES_DB=isolated_test",
    "-e",
    "POSTGRES_PASSWORD=" + admin,
    "-e",
    "FORGIA_DB_APP_PASSWORD=" + appSecret,
    "-e",
    "FORGIA_DB_MIGRATOR_PASSWORD=" + migrator,
    "-e",
    "FORGIA_DB_SCHEDULER_PASSWORD=" + scheduler,
    "-v",
    process.cwd() +
      "/scripts/bootstrap.sql:/docker-entrypoint-initdb.d/10-access.sql:ro",
    "-p",
    "127.0.0.1::5432",
    image,
    "-c",
    "max_locks_per_transaction=1024",
    ...(measureQueries
      ? ["-c", "shared_preload_libraries=pg_stat_statements"]
      : []),
  );
  try {
    const endpoint = docker("port", container, "5432/tcp");
    if (!/^127\.0\.0\.1:\d+$/.test(endpoint))
      throw Error("Non-local PostgreSQL fixture");
    for (let i = 0; ; i++) {
      if (
        docker(
          "exec",
          container,
          "sh",
          "-c",
          "pg_isready -h 127.0.0.1 -U postgres -d isolated_test || true",
        ).includes("accepting connections")
      )
        break;
      if (i >= 100) throw Error("PostgreSQL fixture did not start");
      await delay(250);
    }
    const url = (user, pwd) =>
      `postgresql://${user}:${pwd}@${endpoint}/isolated_test`;
    const env = {
      PATH: process.env.PATH,
      FORGIA_DB_APP_PASSWORD: appSecret,
      DATABASE_URL: url("forgia_migrator", migrator),
    };
    const migrate = () =>
      execFileSync(process.execPath, ["scripts/migrate.mjs"], {
        env,
        stdio: "pipe",
        timeout: 900000,
      });
    migrate();
    const maintenance = url("postgres", admin);
    const web = url("forgia_app", appSecret);
    const run = async (fn) => {
      const db = new pg.Pool({ connectionString: maintenance, max: 6 });
      try {
        return await fn(db);
      } finally {
        await db.end();
      }
    };
    await run((db) =>
      db.query(
        `INSERT INTO public."user"(id,email,name,"isAdmin") VALUES('fixture-admin','admin@fixture.invalid','Fixture',true)`,
      ),
    );
    await work({ run, migrate, web, maintenance, scheduler, env });
  } finally {
    docker("stop", "-t", "5", container);
  }
}
export async function provision(db, id) {
  await db.query(
    "SELECT public.forgia_provision($1,$2,'',$3,'fixture-admin')",
    [id, "Tenant " + id, loginVerifier(id, appSecret)],
  );
}
