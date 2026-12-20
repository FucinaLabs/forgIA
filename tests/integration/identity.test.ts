import { encryptValue, decryptValue } from "../../server/lib/encryption";
import { verifyClientPhotos } from "../support/client-photos";
import { verifyFixedRoles } from "./api/fixed-roles";
import { verifyAuthzRuntimeMatrix } from "./api/authz-matrix";
import { verifyGithub } from "./api/github";
import { verifyJira } from "./api/jira";
import { verifyGitlab } from "./api/gitlab";
import { verifySelectItems } from "../support/select-items";
import { verifyInterviews } from "./api/interviews";
import { verifyTicketing } from "./api/ticketing";
import { verifyRepositories } from "./api/repositories";
import { verifyTeamRetirement } from "./api/team-retirement";
import { verifySmtp } from "./api/smtp";
import { setColorMode } from "../support/color-mode";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  chromium,
  expect,
  request,
  type APIRequestContext,
} from "@playwright/test";
import pg from "pg";
import { getMigrations } from "better-auth/db/migration";
import { getAuth } from "../../server/lib/auth";
import { migrate } from "../../server/lib/migrations";
import {
  cleanupDiagnostics,
  encryptLegacyDiagnostics,
} from "../../server/domains/audit/diagnostics";
import { createBrowserDiagnostics } from "../support/browser-diagnostics";
import {
  verifyAccessBrowser,
  verifyIdentityBeforeHydration,
} from "./browser/access";
import { verifyClientsBrowser } from "./browser/clients";
import { verifyProjectsBrowser } from "./browser/projects";
import { verifyPreferencesBrowser } from "./browser/preferences";
import { verifyTranslations } from "../support/localization";
import { verifyCompaniesBrowser } from "./browser/companies";
import { verifyMonitorMetricsBrowser } from "./browser/monitor";
import { verifyImplementationsBrowser } from "./browser/implementations";
import { verifyCompanies } from "./api/companies";
import { verifyResourceLogos } from "../support/resource-logos";
import { verifyRecoveryApi, verifyRecoveryBrowser } from "./api/recovery";
import { verifyThemes } from "../support/themes";
import { verifyOrganizationKnowledge } from "./api/organization-knowledge";
import { verifyHardening } from "./api/hardening";
import { verifyImplementations } from "./api/implementations";

const base = process.env.FORGIA_TEST_URL!;
const databaseUrl = process.env.FORGIA_TEST_DATABASE_URL!;
if (!base || !databaseUrl || new URL(databaseUrl).pathname !== "/forgia_test")
  throw new Error("Usare solo il database temporaneo forgia_test.");
const bootstrapToken = "integration-only-bootstrap-token-32-characters";
const password = "Integration password! 4729";
process.env.FORGIA_URL = base;
process.env.DATABASE_URL = databaseUrl;
process.env.BETTER_AUTH_SECRET =
  "integration-only-auth-secret-32-characters-minimum";
process.env.FORGIA_BOOTSTRAP_TOKEN = bootstrapToken;

// Independent RFC 6238 implementation to check interoperability with authenticator apps.
function totp(uri: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const secret = new URL(uri).searchParams
    .get("secret")!
    .toUpperCase()
    .replace(/=+$/, "");
  let bits = "";
  for (const character of secret)
    bits += alphabet.indexOf(character).toString(2).padStart(5, "0");
  const key = Buffer.from(
    (bits.match(/.{8}/g) || []).map((byte) => parseInt(byte, 2)),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hash = createHmac("sha1", key).update(counter).digest();
  const offset = hash[hash.length - 1]! & 15;
  return ((hash.readUInt32BE(offset) & 0x7fffffff) % 1000000)
    .toString()
    .padStart(6, "0");
}

async function client() {
  return request.newContext({
    baseURL: base,
    extraHTTPHeaders: { Origin: base },
  });
}
async function post(
  context: APIRequestContext,
  path: string,
  data: unknown,
  expected: number,
) {
  const response = await context.post(path, { data });
  assert.equal(response.status(), expected, path);
  return response;
}

test(
  "Identità, inviti e MFA: controlli server, concorrenza e percorso browser",
  { timeout: 300000 },
  async (t) => {
    const db = new pg.Pool({ connectionString: databaseUrl });
    const admin = await client(),
      stale = await client(),
      member = await client(),
      anonymous = await client();
    let adminId = "",
      memberId = "",
      uri = "",
      backups: string[] = [];
    try {
      await t.test(
        "migrations are versioned, repeatable and match the pinned auth schema",
        async () => {
          const sql = await readFile(
            "server/database/migrations/001_identity.sql",
            "utf8",
          );
          await Promise.all([
            migrate(db, [{ name: "001_identity.sql", sql }]),
            migrate(db, [{ name: "001_identity.sql", sql }]),
          ]);
          await assert.rejects(
            migrate(db, [
              { name: "001_identity.sql", sql: sql + "\n-- changed" },
            ]),
            /modificata/,
          );
          const accessSql = await readFile(
            "server/database/migrations/002_global_access.sql",
            "utf8",
          );
          await Promise.all([
            migrate(db, [{ name: "002_global_access.sql", sql: accessSql }]),
            migrate(db, [{ name: "002_global_access.sql", sql: accessSql }]),
          ]);
          const clientsSql = await readFile(
            "server/database/migrations/003_clients.sql",
            "utf8",
          );
          await Promise.all([
            migrate(db, [{ name: "003_clients.sql", sql: clientsSql }]),
            migrate(db, [{ name: "003_clients.sql", sql: clientsSql }]),
          ]);
          const teamsSql = await readFile(
            "server/database/migrations/004_teams.sql",
            "utf8",
          );
          await Promise.all([
            migrate(db, [{ name: "004_teams.sql", sql: teamsSql }]),
            migrate(db, [{ name: "004_teams.sql", sql: teamsSql }]),
          ]);
          const projectsSql = await readFile(
            "server/database/migrations/005_projects.sql",
            "utf8",
          );
          await Promise.all([
            migrate(db, [{ name: "005_projects.sql", sql: projectsSql }]),
            migrate(db, [{ name: "005_projects.sql", sql: projectsSql }]),
          ]);
          const photosSql = await readFile(
            "server/database/migrations/008_client_photos.sql",
            "utf8",
          );
          await migrate(db, [
            { name: "008_client_photos.sql", sql: photosSql },
          ]);
          await migrate(db, [
            { name: "008_client_photos.sql", sql: photosSql },
          ]);
          const smtpSql = await readFile(
            "server/database/migrations/010_company_smtp.sql",
            "utf8",
          );
          await migrate(db, [{ name: "010_company_smtp.sql", sql: smtpSql }]);
          await migrate(db, [{ name: "010_company_smtp.sql", sql: smtpSql }]);
          const retirementSql = await readFile(
            "server/database/migrations/011_remove_teams.sql",
            "utf8",
          );
          await migrate(db, [
            { name: "011_remove_teams.sql", sql: retirementSql },
          ]);
          await migrate(db, [
            { name: "011_remove_teams.sql", sql: retirementSql },
          ]);
          for (const name of [
            "012_repository_registry.sql",
            "013_project_repositories.sql",
            "014_repository_snapshots.sql",
            "015_ticketing.sql",
            "016_ticketing_policy.sql",
            "017_company_ticketing_systems.sql",
            "018_role_names.sql",
            "019_default_roles.sql",
            "020_gitlab_ticketing.sql",
            "021_github_ticketing.sql",
            "022_unified_roles.sql",
            "023_editable_system_roles.sql",
            "024_impersonation_preview.sql",
            "025_role_impersonation.sql",
            "026_section_visibility.sql",
            "027_project_admin_cross_scope.sql",
            "028_person_cross_scope.sql",
            "029_fixed_roles.sql",
            "030_person_deletion_company.sql",
            "031_person_deletion_installation.sql",
          ]) {
            const sql = await readFile(
              `server/database/migrations/${name}`,
              "utf8",
            );
            await migrate(db, [{ name, sql }]);
            await migrate(db, [{ name, sql }]);
          }
          const plan = await getMigrations(getAuth().options);
          assert.equal(plan.toBeCreated.length, 0);
          assert.equal(plan.toBeAdded.length, 0);
          assert.deepEqual(plan.schemaProblems, []);
        },
      );

      await t.test(
        "team retirement: preserve direct access and unrelated rights, revoke inherited access",
        () => verifyTeamRetirement(db),
      );

      await t.test(
        "custom themes: contrast, preset sharing and strict color validation",
        () => verifyThemes(),
      );

      await t.test(
        "localization catalogs cover UI and capabilities with safe interpolations",
        () => verifyTranslations(),
      );

      await t.test(
        "no signup, no unauthorized data, origin enforced and one bootstrap owner",
        async () => {
          assert.equal(
            (await (await anonymous.get("/api/identity")).json()).state,
            "setup",
          );
          assert.equal(
            (await anonymous.get("/api/admin/overview")).status(),
            401,
          );
          assert.equal(
            (await anonymous.get("/api/admin/diagnostics")).status(),
            401,
          );
          await post(
            anonymous,
            "/api/auth/sign-up/email",
            {
              name: "Intruder",
              email: "intruder@example.test",
              password,
              isAdmin: true,
            },
            404,
          );
          const setup = {
            name: "Anna",
            email: "ANNA@example.test",
            password,
            instanceName: "ForgIA Test",
            bootstrapToken,
          };
          await post(
            anonymous,
            "/api/setup",
            { ...setup, bootstrapToken: "incorrect" },
            403,
          );
          const hostile = await anonymous.post("/api/setup", {
            headers: { Origin: "https://attacker.example" },
            data: setup,
          });
          assert.equal(hostile.status(), 403);
          await post(
            anonymous,
            "/api/setup",
            { ...setup, password: "short" },
            400,
          );
          const race = await Promise.all([
            anonymous.post("/api/setup", { data: setup }),
            anonymous.post("/api/setup", { data: setup }),
          ]);
          assert.deepEqual(
            race.map((response) => response.status()).sort(),
            [201, 409],
          );
          assert.equal(
            (await db.query('SELECT count(*)::int AS n FROM "user"')).rows[0].n,
            1,
          );
          adminId = (
            await db.query('SELECT id FROM "user" WHERE email = $1', [
              "anna@example.test",
            ])
          ).rows[0].id;
          await post(anonymous, "/api/setup", setup, 409);
        },
      );

      await t.test(
        "pending enrollment and old sessions cannot access operational APIs",
        async () => {
          await post(
            admin,
            "/api/auth/sign-in/email",
            { email: "ANNA@example.test", password },
            200,
          );
          await post(
            stale,
            "/api/auth/sign-in/email",
            { email: "anna@example.test", password },
            200,
          );
          assert.equal(
            (await (await admin.get("/api/identity")).json()).state,
            "enroll",
          );
          assert.equal((await admin.get("/api/admin/overview")).status(), 403);
          const initialSetups = await Promise.all(
            [admin, stale].map((context) =>
              context.post("/api/auth/two-factor/enable", {
                data: { password, method: "totp" },
              }),
            ),
          );
          assert.ok(
            initialSetups.every((response) => response.status() === 200),
          );
          const enrollment = await initialSetups[0]!.json();
          const concurrent = await initialSetups[1]!.json();
          uri = enrollment.totpURI;
          backups = enrollment.backupCodes;
          assert.ok(
            uri === concurrent.totpURI,
            "Concurrent setup must reuse the same authenticator key",
          );
          assert.ok(
            JSON.stringify(backups) === JSON.stringify(concurrent.backupCodes),
          );
          assert.equal(
            (await db.query('SELECT count(*)::int AS n FROM "twoFactor"'))
              .rows[0].n,
            1,
          );
          await post(
            anonymous,
            "/api/auth/two-factor/enable",
            { password },
            401,
          );
          const rejectedResume = await post(
            admin,
            "/api/auth/two-factor/enable",
            { password: "wrong-password" },
            400,
          );
          assert.ok(!(await rejectedResume.text()).includes("totpURI"));
          const resumed = await (
            await post(admin, "/api/auth/two-factor/enable", { password }, 200)
          ).json();
          assert.ok(
            uri === resumed.totpURI,
            "Resuming setup must keep a previously scanned QR valid",
          );
          assert.ok(
            JSON.stringify(backups) === JSON.stringify(resumed.backupCodes),
          );
          await post(
            admin,
            "/api/auth/two-factor/verify-backup-code",
            { code: backups[0] },
            403,
          );
          await post(
            admin,
            "/api/auth/two-factor/generate-backup-codes",
            { password },
            403,
          );
          const stored = (
            await db.query('SELECT secret, "backupCodes" FROM "twoFactor"')
          ).rows[0];
          assert.ok(
            !stored.secret.includes(new URL(uri).searchParams.get("secret")),
          );
          assert.ok(!stored.backupCodes.includes(backups[0]));
          assert.equal((await admin.get("/api/admin/overview")).status(), 403);
          await post(
            admin,
            "/api/auth/two-factor/verify-totp",
            { code: totp(uri) === "000000" ? "111111" : "000000" },
            401,
          );
          const [activation, overlappingResume] = await Promise.all([
            admin.post("/api/auth/two-factor/verify-totp", {
              data: { code: totp(uri) },
            }),
            stale.post("/api/auth/two-factor/enable", { data: { password } }),
          ]);
          assert.equal(activation.status(), 200);
          assert.ok([200, 400].includes(overlappingResume.status()));
          const afterRace = (
            await db.query(
              'SELECT secret, "backupCodes", verified FROM "twoFactor"',
            )
          ).rows[0];
          assert.ok(
            afterRace.secret === stored.secret &&
              afterRace.backupCodes === stored.backupCodes,
            "Concurrent activation and resumption must not rotate the factor",
          );
          assert.equal(afterRace.verified, true);
          assert.equal(
            (await (await admin.get("/api/identity")).json()).state,
            "authenticated",
          );
          assert.equal((await admin.get("/api/admin/overview")).status(), 200);
          const legacyReference = randomUUID();
          await db.query(
            "ALTER TABLE public.forgia_diagnostic ALTER COLUMN details_encrypted DROP NOT NULL",
          );
          await db.query(
            "ALTER TABLE public.forgia_diagnostic DROP CONSTRAINT diagnostic_no_plaintext",
          );
          await db.query(
            "INSERT INTO public.forgia_diagnostic(source,reference_id,event,details) VALUES('server',$1,'legacy',$2::jsonb)",
            [legacyReference, JSON.stringify({ status: 501 })],
          );
          await db.query(
            "ALTER TABLE public.forgia_diagnostic ADD CONSTRAINT diagnostic_no_plaintext CHECK (details = '{}'::jsonb) NOT VALID",
          );
          await encryptLegacyDiagnostics(db);
          const legacy = (
            await db.query(
              "SELECT details, details_encrypted, organization_id FROM public.forgia_diagnostic WHERE reference_id=$1",
              [legacyReference],
            )
          ).rows[0];
          assert.deepEqual(legacy.details, {});
          assert.equal(legacy.organization_id, null);
          assert.deepEqual(
            JSON.parse(
              decryptValue(
                legacy.details_encrypted,
                "diagnostic",
                "installation",
              ),
            ),
            { status: 501 },
          );
          const diagnosticReference = randomUUID();
          await db.query(
            "INSERT INTO public.forgia_diagnostic(source,reference_id,event,details_encrypted) VALUES('server',$1,'server-error',$2)",
            [
              diagnosticReference,
              encryptValue(
                JSON.stringify({ status: 500, errorType: "TypeError" }),
                "diagnostic",
                "installation",
              ),
            ],
          );
          const diagnosticResponse = await admin.get(
            `/api/admin/diagnostics?q=${diagnosticReference}`,
          );
          assert.equal(diagnosticResponse.status(), 200);
          assert.match(
            diagnosticResponse.headers()["cache-control"],
            /no-store/,
          );
          const diagnosticPage = await diagnosticResponse.json();
          assert.equal(diagnosticPage.items.length, 1);
          assert.equal(
            diagnosticPage.items[0].referenceId,
            diagnosticReference,
          );
          assert.equal(diagnosticPage.items[0].details.errorType, "TypeError");
          const expiredReference = randomUUID();
          await db.query(
            "INSERT INTO public.forgia_diagnostic(source,reference_id,event,created_at,details_encrypted) VALUES('server',$1,'server-error',now() - interval '31 days',$2)",
            [
              expiredReference,
              encryptValue("{}", "diagnostic", "installation"),
            ],
          );
          await cleanupDiagnostics(db);
          assert.equal(
            (
              await db.query(
                "SELECT 1 FROM public.forgia_diagnostic WHERE reference_id=$1",
                [expiredReference],
              )
            ).rowCount,
            0,
          );
          assert.equal(
            (
              await db.query(
                "SELECT 1 FROM public.forgia_diagnostic WHERE reference_id=$1",
                [diagnosticReference],
              )
            ).rowCount,
            1,
          );
          assert.equal((await stale.get("/api/admin/overview")).status(), 403);
          assert.equal(
            (await (await stale.get("/api/identity")).json()).state,
            "reauthenticate",
          );
          const afterActivation = await post(
            stale,
            "/api/auth/two-factor/enable",
            { password },
            400,
          );
          assert.ok(!(await afterActivation.text()).includes("totpURI"));
          await post(admin, "/api/auth/two-factor/disable", { password }, 404);
          await post(
            admin,
            "/api/auth/two-factor/verify-totp",
            { code: totp(uri), trustDevice: true },
            400,
          );
          // Other scenarios exercise separate authentication attempts, not this scenario's rate window.
          await db.query('TRUNCATE "rateLimit"');
        },
      );

      await t.test(
        "invitations are bound to email, single-use, revocable, replaceable and expiring",
        async () => {
          const create = async (email: string) =>
            await (
              await post(
                admin,
                "/api/admin/invitations",
                { email, delivery: "link" },
                201,
              )
            ).json();
          const invitation = await create("LUCA@example.test");
          const token = new URLSearchParams(
            new URL(invitation.link).hash.slice(1),
          ).get("token")!;
          assert.equal(
            (
              await (
                await post(
                  anonymous,
                  "/api/invitations/preview",
                  { token },
                  200,
                )
              ).json()
            ).email,
            "luca@example.test",
          );
          assert.ok(
            Math.abs(
              new Date(invitation.invitation.expiresAt).getTime() -
                Date.now() -
                48 * 3600000,
            ) < 10000,
          );
          await post(
            anonymous,
            "/api/invitations/accept",
            { token, email: "other@example.test", name: "Luca", password },
            400,
          );
          await post(
            anonymous,
            "/api/invitations/accept",
            {
              token,
              email: "luca@example.test",
              name: "Luca",
              password,
              isAdmin: true,
            },
            400,
          );
          const acceptBody = {
            token,
            email: "luca@example.test",
            name: "Luca",
            password,
          };
          const race = await Promise.all([
            anonymous.post("/api/invitations/accept", { data: acceptBody }),
            anonymous.post("/api/invitations/accept", { data: acceptBody }),
          ]);
          assert.deepEqual(
            race.map((response) => response.status()).sort(),
            [201, 400],
          );
          await post(anonymous, "/api/invitations/preview", { token }, 404);
          await post(
            admin,
            "/api/admin/invitations",
            { email: "luca@example.test", delivery: "link" },
            409,
          );
          memberId = (
            await db.query('SELECT id FROM "user" WHERE email = $1', [
              "luca@example.test",
            ])
          ).rows[0].id;
          for (const kind of ["revoked", "expired", "replaced"]) {
            const item = await create(`${kind}@example.test`);
            const token = new URLSearchParams(
              new URL(item.link).hash.slice(1),
            ).get("token")!;
            if (kind === "revoked")
              await post(
                admin,
                `/api/admin/invitations/${item.invitation.id}/revoke`,
                {},
                200,
              );
            if (kind === "expired")
              await db.query(
                "UPDATE forgia_invitation SET expires_at = now() - interval '1 minute' WHERE id = $1",
                [item.invitation.id],
              );
            if (kind === "replaced") await create(`${kind}@example.test`);
            await post(anonymous, "/api/invitations/preview", { token }, 404);
            await post(
              anonymous,
              "/api/invitations/accept",
              { token, email: `${kind}@example.test`, name: kind, password },
              400,
            );
          }
          await post(
            admin,
            "/api/admin/invitations",
            { email: "mail@example.test", delivery: "email" },
            422,
          );
          const overview = await (
            await admin.get("/api/admin/overview")
          ).text();
          assert.ok(
            !overview.includes(token) &&
              !overview.includes("token_hash") &&
              !overview.includes("backupCodes"),
          );
          const audits = (await db.query("SELECT * FROM forgia_audit")).rows;
          assert.ok(
            !JSON.stringify(audits).includes(password) &&
              !JSON.stringify(audits).includes(token),
          );
          const oversized = await admin.post("/api/admin/invitations", {
            data: {
              email: "size@example.test",
              delivery: "link",
              extra: "x".repeat(17000),
            },
          });
          assert.equal(oversized.status(), 413);
          assert.equal(
            (await anonymous.get("/api/does-not-exist")).status(),
            404,
          );
        },
      );

      await t.test(
        "personal admin permissions, self-demotion and concurrent cross-demotion",
        async () => {
          await post(
            member,
            "/api/auth/sign-in/email",
            { email: "luca@example.test", password },
            200,
          );
          const enrollment = await (
            await post(member, "/api/auth/two-factor/enable", { password }, 200)
          ).json();
          await post(
            member,
            "/api/auth/two-factor/verify-totp",
            { code: totp(enrollment.totpURI) },
            200,
          );
          assert.equal((await member.get("/api/admin/overview")).status(), 403);
          assert.equal(
            (await member.get("/api/admin/diagnostics")).status(),
            403,
          );
          assert.equal(
            (
              await member.patch("/api/admin/settings", {
                data: { name: "Non autorizzato", invitationTtlHours: 48 },
              })
            ).status(),
            403,
          );
          await post(
            member,
            `/api/admin/people/${memberId}/admin`,
            { isAdmin: true },
            403,
          );
          await post(
            admin,
            `/api/admin/people/${adminId}/admin`,
            { isAdmin: false },
            400,
          );
          await post(
            admin,
            `/api/admin/people/${memberId}/admin`,
            { isAdmin: true },
            200,
          );
          assert.equal((await member.get("/api/admin/overview")).status(), 200);
          const cross = await Promise.all([
            admin.post(`/api/admin/people/${memberId}/admin`, {
              data: { isAdmin: false },
            }),
            member.post(`/api/admin/people/${adminId}/admin`, {
              data: { isAdmin: false },
            }),
          ]);
          assert.deepEqual(
            cross.map((response) => response.status()).sort(),
            [200, 403],
          );
          assert.equal(
            (
              await db.query(
                'SELECT count(*)::int AS n FROM "user" WHERE "isAdmin"',
              )
            ).rows[0].n,
            1,
          );
          // Restore the test fixture only; this database is ephemeral and never the real installation.
          await db.query('UPDATE "user" SET "isAdmin" = (id = $1)', [adminId]);
          assert.equal((await member.get("/api/admin/overview")).status(), 403);
        },
      );

      await t.test(
        "fixed roles: migration, five scopes, read-only participation, revocation and isolation",
        async () => {
          await verifyAuthzRuntimeMatrix({
            admin,
            member,
            anonymous,
            stale,
          });
          await verifyFixedRoles({
            db,
            admin,
            member,
            anonymous,
            stale,
            adminId,
            memberId,
          });
        },
      );
      await t.test(
        "organization knowledge: inherited context, admin management and tenant isolation",
        () =>
          verifyOrganizationKnowledge({
            admin,
            member,
            anonymous,
            stale,
          }),
      );
      await t.test(
        "user removal is scoped and installation deletion preserves history",
        async () => {
          const id = randomUUID();
          const email = `${id}@example.test`;
          await db.query(
            'INSERT INTO public."user"(id,name,email) VALUES($1,$2,$3)',
            [id, "Removal fixture", email],
          );
          const created = await admin.post("/api/companies", {
            data: { name: "Removal fixture company" },
          });
          assert.equal(created.status(), 201, await created.text());
          const other = await created.json();
          await db.query(
            "INSERT INTO public.forgia_organization_member(organization_id,person_id) VALUES($1,$2)",
            [other.id, id],
          );
          const clientId = randomUUID();
          const projectId = randomUUID();
          await db.query(
            "INSERT INTO public.forgia_client(id,name) VALUES($1,'Removal client')",
            [clientId],
          );
          await db.query(
            "INSERT INTO public.forgia_project(id,client_id,name) VALUES($1,$2,'Removal project')",
            [projectId, clientId],
          );
          await db.query(
            "INSERT INTO public.forgia_client_manager(client_id,person_id) VALUES($1,$2)",
            [clientId, id],
          );
          await db.query(
            "INSERT INTO public.forgia_project_person(project_id,person_id,direct) VALUES($1,$2,true)",
            [projectId, id],
          );
          const path = `/api/admin/people/${id}`;
          assert.equal(
            (
              await anonymous.delete(path, { data: { scope: "company" } })
            ).status(),
            401,
          );
          assert.equal(
            (
              await member.delete(path, { data: { scope: "company" } })
            ).status(),
            403,
          );
          assert.equal(
            (
              await admin.delete(`/api/admin/people/${adminId}`, {
                data: { scope: "installation" },
              })
            ).status(),
            400,
          );
          assert.equal(
            (await admin.delete(path, { data: { scope: "company" } })).status(),
            200,
          );
          assert.equal(
            (await db.query('SELECT 1 FROM public."user" WHERE id=$1', [id]))
              .rowCount,
            1,
          );
          assert.deepEqual(
            (
              await db.query(
                "SELECT organization_id::text FROM public.forgia_organization_member WHERE person_id=$1",
                [id],
              )
            ).rows.map((row) => row.organization_id),
            [other.id],
          );
          await db.query(
            "INSERT INTO public.forgia_organization_member(organization_id,person_id) VALUES('00000000-0000-4000-8000-000000000001',$1)",
            [id],
          );
          assert.equal(
            (
              await db.query(
                "SELECT 1 FROM public.forgia_project_person WHERE person_id=$1",
                [id],
              )
            ).rowCount,
            0,
          );
          assert.equal(
            (
              await db.query(
                "SELECT 1 FROM public.forgia_client_manager WHERE person_id=$1",
                [id],
              )
            ).rowCount,
            0,
          );
          assert.equal(
            (
              await db.query(
                "SELECT access_revision FROM public.forgia_project WHERE id=$1",
                [projectId],
              )
            ).rows[0].access_revision,
            1,
          );
          await db.query(
            "INSERT INTO public.forgia_audit(actor_id,action) VALUES($1,'fixture')",
            [id],
          );
          assert.equal(
            (
              await admin.delete(path, { data: { scope: "installation" } })
            ).status(),
            200,
          );
          assert.equal(
            (await db.query('SELECT 1 FROM public."user" WHERE id=$1', [id]))
              .rowCount,
            0,
          );
          assert.equal(
            (
              await db.query(
                "SELECT 1 FROM public.forgia_organization_member WHERE person_id=$1",
                [id],
              )
            ).rowCount,
            0,
          );
          assert.equal(
            (
              await db.query(
                "SELECT 1 FROM public.forgia_audit WHERE action='fixture' AND actor_id IS NULL",
              )
            ).rowCount,
            1,
          );
        },
      );
      // Independent project administration makes company integration choices available,
      // without granting rights on any of the resources exercised by provider tests.
      const grantSections = async () => {
        await db.query(
          "INSERT INTO forgia_client(id,name) VALUES('11111111-1111-4111-8111-111111111111','Section fixture') ON CONFLICT DO NOTHING",
        );
        await db.query(
          "INSERT INTO forgia_project(id,client_id,name) VALUES('22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111','Section fixture') ON CONFLICT DO NOTHING",
        );
        await db.query(
          "INSERT INTO forgia_project_person(project_id,person_id,direct,is_project_admin) VALUES('22222222-2222-4222-8222-222222222222',$1,true,true) ON CONFLICT(project_id,person_id) DO UPDATE SET direct=true,is_project_admin=true",
          [memberId],
        );
      };
      await t.test(
        "user impersonation uses target permissions for real writes and restores actor",
        async () => {
          assert.equal(
            (
              await post(
                anonymous,
                "/api/impersonation/start",
                { targetId: memberId },
                401,
              )
            ).status(),
            401,
          );
          assert.equal(
            (
              await post(
                member,
                "/api/impersonation/start",
                { targetId: adminId },
                403,
              )
            ).status(),
            403,
          );
          assert.equal(
            (
              await post(
                stale,
                "/api/impersonation/start",
                { targetId: memberId },
                403,
              )
            ).status(),
            403,
          );
          await post(
            admin,
            "/api/impersonation/start",
            { targetId: memberId },
            200,
          );
          try {
            const identity = await (await admin.get("/api/identity")).json();
            assert.equal(identity.user.id, memberId);
            assert.equal(identity.preview.actor.id, adminId);
            assert.equal(
              (await admin.get("/api/admin/overview")).status(),
              403,
            );
            assert.equal(
              (
                await post(
                  admin,
                  "/api/impersonation/start",
                  { targetId: adminId },
                  403,
                )
              ).status(),
              403,
            );
            assert.equal(
              (
                await post(
                  admin,
                  "/api/auth/two-factor/generate-backup-codes",
                  {},
                  403,
                )
              ).status(),
              403,
            );
            // A temporary test-only appointment proves that writes execute with the target identity.
            await db.query('UPDATE "user" SET "isAdmin"=true WHERE id=$1', [
              memberId,
            ]);
            const name = "impersonation-test-client";
            const created = await post(
              admin,
              "/api/clients",
              { name, description: "" },
              201,
            );
            const client = await created.json();
            const row = await db.query(
              "SELECT actor_id FROM forgia_audit WHERE action='client.created' AND target_id=$1 ORDER BY id DESC LIMIT 1",
              [client.id],
            );
            assert.equal(row.rows[0]?.actor_id, memberId);
            const provenance = await db.query(
              "SELECT actor_id,target_id,method,path FROM public.forgia_impersonation_action WHERE actor_id=$1 AND target_id=$2 AND path='/api/clients' ORDER BY id DESC LIMIT 1",
              [adminId, memberId],
            );
            assert.deepEqual(provenance.rows[0], {
              actor_id: adminId,
              target_id: memberId,
              method: "POST",
              path: "/api/clients",
            });
            assert.equal((await admin.get("/api/ai")).status(), 403);
            assert.equal(
              (await admin.post("/api/ai?x=1", { data: {} })).status(),
              403,
            );
            assert.equal(
              (
                await admin.put("/api/admin/ai-exclusions?x=1", { data: {} })
              ).status(),
              403,
            );
            assert.equal(
              (await admin.put("/api/admin/smtp", { data: {} })).status(),
              403,
            );
            assert.equal(
              (await admin.patch("/api/admin/settings", { data: {} })).status(),
              403,
            );
            await db.query("DELETE FROM forgia_client WHERE id=$1", [
              client.id,
            ]);
          } finally {
            await db.query('UPDATE "user" SET "isAdmin"=false WHERE id=$1', [
              memberId,
            ]);
            await post(admin, "/api/impersonation/stop", {}, 200);
          }
          const restored = await (await admin.get("/api/identity")).json();
          assert.equal(restored.user.id, adminId);
          assert.equal(restored.preview, undefined);
        },
      );

      await t.test(
        "role impersonation uses the normal APIs but rejects writes",
        async () => {
          const previewClient = await (
            await post(
              admin,
              "/api/clients",
              { name: "Cliente anteprima ruolo", description: "" },
              201,
            )
          ).json();
          const previewProject = await (
            await post(
              admin,
              "/api/projects",
              {
                clientId: previewClient.id,
                name: "Progetto anteprima ruolo",
                description: "",
              },
              201,
            )
          ).json();
          await post(
            anonymous,
            "/api/impersonation/role",
            { scope: "project", id: "system-project-admin" },
            401,
          );
          await post(
            member,
            "/api/impersonation/role",
            { scope: "project", id: "system-project-admin" },
            403,
          );
          await post(
            admin,
            "/api/impersonation/role",
            { scope: "project", id: "system-project-admin" },
            200,
          );
          let syntheticId = "";
          try {
            const identity = await (await admin.get("/api/identity")).json();
            syntheticId = identity.user.id;
            assert.match(syntheticId, /^preview:/);
            assert.equal(identity.preview.mode, "role");
            assert.equal(identity.preview.actor.id, adminId);
            assert.equal(identity.user.isAdmin, false);
            assert.equal((await admin.get("/api/clients")).status(), 200);
            assert.equal((await admin.get("/api/projects")).status(), 200);
            assert.equal(
              (await admin.get("/api/admin/overview")).status(),
              403,
            );
            await post(
              admin,
              "/api/clients",
              { name: "must-not-be-created", description: "" },
              403,
            );
            await post(
              admin,
              "/api/impersonation/start",
              { targetId: memberId },
              403,
            );
          } finally {
            await post(admin, "/api/impersonation/stop", {}, 200);
          }
          const restored = await (await admin.get("/api/identity")).json();
          assert.equal(restored.user.id, adminId);
          assert.equal(restored.preview, undefined);
          assert.equal(
            (
              await db.query('SELECT 1 FROM public."user" WHERE id=$1', [
                syntheticId,
              ])
            ).rowCount,
            0,
          );
          await post(
            admin,
            "/api/impersonation/role",
            { scope: "project", id: "system-project-admin" },
            200,
          );
          const expiredId = (await (await admin.get("/api/identity")).json())
            .user.id;
          await db.query(
            "UPDATE public.forgia_role_preview SET expires_at=now()-interval '1 second' WHERE synthetic_id=$1",
            [expiredId],
          );
          assert.equal(
            (await (await admin.get("/api/identity")).json()).user.id,
            adminId,
          );
          assert.equal(
            (
              await db.query('SELECT 1 FROM public."user" WHERE id=$1', [
                expiredId,
              ])
            ).rowCount,
            0,
          );
          await db.query("DELETE FROM forgia_project WHERE id=$1", [
            previewProject.id,
          ]);
          await db.query("DELETE FROM forgia_client WHERE id=$1", [
            previewClient.id,
          ]);
        },
      );

      await grantSections();
      await t.test(
        "logos: authorized reads, revisions and company isolation",
        async () => {
          await verifyClientPhotos(admin, member, anonymous, stale);
          await verifyResourceLogos(admin, member, anonymous, stale);
        },
      );

      await grantSections();
      await t.test(
        "companies: isolated data, administrators, shared accounts, invitations and concurrent revocation",
        async () => {
          await verifyCompanies({
            db,
            admin,
            member,
            anonymous,
            stale,
            memberId,
          });
        },
      );

      await t.test(
        "SMTP: permissions, encryption, revisions, company isolation and fallback",
        async () => {
          await verifySmtp(db, admin, member, anonymous, stale);
        },
      );

      await t.test(
        "Account recovery: self-service anti-enumeration, admin MFA reset and single-use tokens",
        async () => {
          await verifyRecoveryApi(
            db,
            admin,
            member,
            anonymous,
            adminId,
            memberId,
            "00000000-0000-4000-8000-000000000001",
          );
        },
      );

      await grantSections();
      await t.test(
        "Git HTTPS: public/private access, secrets, branches, migration, leases and company isolation",
        () => verifyRepositories(db, admin, member, anonymous, stale, memberId),
      );

      await grantSections();
      await t.test(
        "Ticketing: Redmine, personal encryption, project permissions and remote status filters",
        () => verifyTicketing(db, admin, member, anonymous, stale, memberId),
      );

      await grantSections();
      await t.test(
        "GitLab Issues: personal keys, IID, filters, missing totals, scope and company isolation",
        () => verifyGitlab(db, admin, member, anonymous, stale, memberId),
      );
      await grantSections();
      await t.test(
        "GitHub Issues: personal keys, repository scope, assigned issues, PR exclusion and search limits",
        () => verifyGithub(db, admin, member, anonymous, stale, memberId),
      );
      await t.test(
        "Interviews: saved dialogue, provider writes, confirmation, conflicts and isolation",
        () => verifyInterviews(db, admin, member, anonymous, stale, memberId),
      );
      await t.test(
        "Select options: localized alphabetic order, groups, values and numeric sizes",
        () => verifySelectItems(),
      );
      await t.test(
        "Jira Cloud: OAuth, UI, refresh, scope and interview publication",
        () => verifyJira(db, admin, member, anonymous, stale),
      );
      await t.test(
        "Hardening: key rotation pagination, orphan cleanup, delete dir, purge guard, assignments and impersonation",
        () =>
          verifyHardening({
            db,
            admin,
            member,
            adminId,
            memberId,
            databaseUrl,
            authSecret: process.env.BETTER_AUTH_SECRET!,
            bootstrapToken,
          }),
      );
      await t.test(
        "Implementations: queue timeout, pagination, lease/stale recovery, cancel races, push recovery, cleanup, diff artifacts and reconcile SHA",
        () =>
          verifyImplementations({
            memberId,
            db,
            admin,
            member,
            adminId,
            databaseUrl,
            authSecret: process.env.BETTER_AUTH_SECRET!,
            bootstrapToken,
          }),
      );

      await t.test(
        "password alone cannot log in again; a recovery code is consumed atomically",
        async () => {
          await post(admin, "/api/auth/sign-out", {}, 200);
          assert.equal((await admin.get("/api/admin/overview")).status(), 401);
          const second = await client();
          try {
            for (const context of [admin, second]) {
              const challenge = await (
                await post(
                  context,
                  "/api/auth/sign-in/email",
                  { email: "anna@example.test", password },
                  200,
                )
              ).json();
              assert.equal(challenge.twoFactorRedirect, true);
              assert.equal(
                (await context.get("/api/admin/overview")).status(),
                401,
              );
            }
            const race = await Promise.all([
              admin.post("/api/auth/two-factor/verify-backup-code", {
                data: { code: backups[0] },
              }),
              second.post("/api/auth/two-factor/verify-backup-code", {
                data: { code: backups[0] },
              }),
            ]);
            assert.equal(
              race.filter((response) => response.status() === 200).length,
              1,
            );
            assert.equal(
              race.filter((response) => response.status() >= 400).length,
              1,
            );
            const winner = race[0]!.status() === 200 ? admin : second;
            const regenerated = await (
              await post(
                winner,
                "/api/auth/two-factor/generate-backup-codes",
                { password },
                200,
              )
            ).json();
            assert.equal(regenerated.backupCodes.length, 10);
            const fresh = await client();
            try {
              await post(
                fresh,
                "/api/auth/sign-in/email",
                { email: "anna@example.test", password },
                200,
              );
              await post(
                fresh,
                "/api/auth/two-factor/verify-backup-code",
                { code: backups[1] },
                401,
              );
              await post(
                fresh,
                "/api/auth/two-factor/verify-backup-code",
                { code: regenerated.backupCodes[0] },
                200,
              );
              assert.equal(
                (await fresh.get("/api/admin/overview")).status(),
                200,
              );
            } finally {
              await fresh.dispose();
            }
          } finally {
            await second.dispose();
          }
        },
      );

      await t.test(
        "browser setup → TOTP → invite → invited account; responsive screens",
        async () => {
          // Recreate the fixture to exercise the first-run UI independently of the API tests.
          await db.query(
            'TRUNCATE "user", forgia_instance, forgia_rate_limit, "rateLimit", verification RESTART IDENTITY CASCADE',
          );
          await mkdir(".data/test-artifacts", { recursive: true });
          const browser = await chromium.launch({ headless: true });
          const diagnostics = createBrowserDiagnostics(base);
          try {
            const context = await browser.newContext({
              viewport: { width: 1440, height: 1050 },
              colorScheme: "light",
            });
            diagnostics.attach(context);
            context.setDefaultTimeout(12000);
            const page = await context.newPage();
            async function accountItem(target: typeof page, name: string) {
              await target
                .getByRole("button", { name: "Menu account", exact: true })
                .click();
              await target.getByRole("menuitem", { name, exact: true }).click();
            }
            const externalRequests: string[] = [];
            let overviewReads = 0;
            page.on("request", (request) => {
              if (new URL(request.url()).origin !== new URL(base).origin)
                externalRequests.push(request.url());
              if (new URL(request.url()).pathname === "/api/admin/overview")
                overviewReads++;
            });
            await page.goto(base);
            await page
              .getByRole("heading", { name: "Crea il primo amministratore" })
              .waitFor();
            await verifyIdentityBeforeHydration(page);
            // The heading is SSR-rendered; wait for the mounted app before
            // entering a draft that must survive a color-mode change.
            await setColorMode(page, "light");
            await page.getByLabel("Nome dello spazio").fill("Studio ForgIA");
            await setColorMode(page, "dark");
            await page.locator("html.dark").waitFor();
            assert.equal(
              await page.getByLabel("Nome dello spazio").inputValue(),
              "Studio ForgIA",
              "Changing theme must keep the form mounted",
            );
            await page.reload();
            await page.locator("html.dark").waitFor();
            await page.screenshot({
              path: ".data/test-artifacts/configurazione-scura.png",
              fullPage: true,
            });
            await setColorMode(page, "light");
            await page.locator("html.light").waitFor();
            await page.screenshot({
              path: ".data/test-artifacts/configurazione.png",
              fullPage: true,
            });
            await page.getByLabel("Nome dello spazio").fill("Studio ForgIA");
            await page.getByLabel("Il tuo nome", { exact: true }).fill("Anna");
            await page.getByLabel("Email personale").fill("anna@example.test");
            await page.getByLabel("Password", { exact: true }).fill(password);
            await page
              .getByLabel("Conferma password", { exact: true })
              .fill(password);
            await page
              .getByLabel("Codice di installazione")
              .fill(bootstrapToken);
            await page
              .getByRole("button", { name: "Crea account e continua" })
              .click();
            await page
              .getByRole("heading", { name: "Configura l’app autenticatore" })
              .waitFor();
            async function enroll(target: typeof page) {
              async function connect() {
                await target
                  .getByLabel("Conferma la tua password")
                  .fill(password);
                const [response] = await Promise.all([
                  target.waitForResponse(
                    (response) =>
                      new URL(response.url()).pathname ===
                        "/api/auth/two-factor/enable" &&
                      response.request().method() === "POST",
                  ),
                  target
                    .getByRole("button", { name: "Collega autenticatore" })
                    .click(),
                ]);
                assert.equal(response.status(), 200, "MFA enrollment response");
                const secret = await target
                  .locator(".manual-secret")
                  .textContent();
                assert.ok(secret, "Enrollment must display a manual key");
                return secret;
              }
              const secret = await connect();
              await verifyIdentityBeforeHydration(target);
              await target.reload();
              await target
                .getByRole("heading", { name: "Configura l’app autenticatore" })
                .waitFor();
              assert.ok(
                secret === (await connect()),
                "Reloading must keep the scanned key valid",
              );
              await target
                .getByLabel("Codice a 6 cifre")
                .fill(totp(`otpauth://totp/ForgIA?secret=${secret}`));
              await target.getByRole("button", { name: "Attiva MFA" }).click();
              await target
                .getByRole("heading", { name: "Conserva i codici di recupero" })
                .waitFor();
              assert.equal(
                await target.locator(".backup-codes code").count(),
                10,
              );
              await target.getByRole("checkbox").check();
              await target
                .getByRole("link", { name: "Vai alla panoramica", exact: true })
                .click();
              return `otpauth://totp/ForgIA?secret=${secret}`;
            }
            const adminAuthenticator = await enroll(page);
            await page.getByRole("heading", { name: "Dashboard" }).waitFor();
            await page
              .getByRole("heading", { name: "Progetti attivi" })
              .waitFor();
            await setColorMode(page, "dark");
            await page.locator("html.dark").waitFor();
            await page.screenshot({
              path: ".data/test-artifacts/panoramica-scura.png",
              fullPage: true,
            });
            await setColorMode(page, "light");
            await page.setViewportSize({ width: 1920, height: 1080 });
            await page.screenshot({
              path: ".data/test-artifacts/panoramica.png",
              fullPage: true,
            });
            await page.setViewportSize({ width: 320, height: 900 });
            await page.screenshot({
              path: ".data/test-artifacts/dashboard-mobile.png",
              fullPage: true,
            });
            assert.equal(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
              true,
            );
            await page.setViewportSize({ width: 1440, height: 1050 });
            const readsBeforePeople = overviewReads;
            await page
              .getByRole("link", { name: "Utenti", exact: true })
              .click();
            await page
              .getByRole("heading", { name: "Utenti", exact: true })
              .waitFor();
            assert.equal(
              await page.getByLabel("Durata dei nuovi inviti (ore)").count(),
              0,
            );
            assert.equal(
              overviewReads,
              readsBeforePeople + 1,
              "People data is loaded when opening its dedicated page",
            );
            // A failed read after a successful command must not repeat the command or lose its result.
            let invite = "";
            await diagnostics.allowFailure(
              (url, status) =>
                url.startsWith(`${base}/api/admin/overview`) && status === 500,
              async () => {
                await page.route("**/api/admin/overview", (route) =>
                  route.fulfill({
                    status: 500,
                    contentType: "application/json",
                    body: '{"message":"Errore di lettura di test"}',
                  }),
                );
                await page
                  .getByRole("button", { name: "Invita", exact: true })
                  .click();
                await page
                  .getByLabel("Email", { exact: true })
                  .fill("luca@example.test");
                await page
                  .getByRole("button", { name: "Crea invito", exact: true })
                  .click();
                await page.getByLabel("Link personale").waitFor();
                invite = await page.getByLabel("Link personale").inputValue();
                await page
                  .getByText("Impossibile aggiornare gli utenti e i ruoli.", {
                    exact: true,
                  })
                  .waitFor();
                await page
                  .getByRole("button", { name: "Nascondi", exact: true })
                  .click();
                await page
                  .getByRole("dialog")
                  .getByRole("button", { name: "Chiudi", exact: true })
                  .click();
                await page.getByRole("dialog").waitFor({ state: "hidden" });
                await page.unroute("**/api/admin/overview");
              },
            );
            await page
              .getByRole("button", { name: "Riprova caricamento" })
              .click();
            await page
              .getByText("Impossibile aggiornare gli utenti e i ruoli.", {
                exact: true,
              })
              .waitFor({ state: "hidden" });

            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({
              path: ".data/test-artifacts/utenti.png",
              fullPage: true,
            });
            const removalId = randomUUID();
            const removalEmail = `${removalId}@example.test`;
            await db.query(
              'INSERT INTO public."user"(id,name,email) VALUES($1,$2,$3)',
              [removalId, "Browser removal", removalEmail],
            );
            await page.reload();
            const removalRow = page
              .getByRole("table", { name: "Utenti" })
              .getByRole("row")
              .filter({ hasText: removalEmail });
            await removalRow
              .getByRole("button", { name: "Rimuovi utente" })
              .click();
            const removalDialog = page.getByRole("dialog", {
              name: "Rimuovi utente",
            });
            const removalRadios = removalDialog.getByRole("radio");
            await removalRadios.nth(0).focus();
            await page.keyboard.press("ArrowDown");
            await expect(removalRadios.nth(1)).toBeChecked();
            await page.keyboard.press("ArrowUp");
            await expect(removalRadios.nth(0)).toBeChecked();
            await removalDialog
              .getByRole("button", { name: "Continua" })
              .click();
            const confirmation = page.getByRole("dialog", {
              name: "Conferma rimozione utente",
            });
            await confirmation
              .getByLabel("Per confermare, inserisci:")
              .fill(removalEmail);
            await confirmation
              .getByRole("button", { name: "Rimuovi utente" })
              .click();
            await removalRow.waitFor({ state: "hidden" });
            await page
              .getByRole("link", { name: "Organizzazione", exact: true })
              .click();
            await page
              .getByRole("heading", {
                name: "Profilo",
                exact: true,
              })
              .waitFor();
            await page.reload();
            await page
              .getByRole("heading", { name: "Profilo", exact: true })
              .waitFor();
            assert.equal(await page.title(), "Profilo · ForgIA");
            await page
              .getByLabel("Nome", { exact: true })
              .fill("Studio aggiornato");
            await diagnostics.allowFailure(
              (url, status) =>
                url.startsWith(`${base}/api/admin/settings`) && status === 500,
              async () => {
                await page.route("**/api/admin/settings", (route) =>
                  route.fulfill({
                    status: 500,
                    contentType: "application/json",
                    body: '{"message":"Errore di scrittura di test"}',
                  }),
                );
                await page
                  .getByRole("button", { name: "Salva modifiche" })
                  .click();
                await page
                  .locator(".forgia-notification")
                  .filter({ hasText: "Operazione non riuscita. Riprova." })
                  .waitFor();
                assert.equal(
                  await page.getByLabel("Nome", { exact: true }).inputValue(),
                  "Studio aggiornato",
                  "Failed settings saves keep the draft",
                );
                await page.unroute("**/api/admin/settings");
              },
            );
            await page.getByRole("button", { name: "Salva modifiche" }).click();
            await page
              .getByText("Impostazioni salvate.", { exact: true })
              .waitFor();
            const savedNotice = page
              .locator(".forgia-notification")
              .filter({ hasText: "Impostazioni salvate." });
            const bounds = await savedNotice.boundingBox();
            assert.ok(
              bounds && bounds.x > 500 && bounds.y > 300,
              "Notification is at the bottom right",
            );
            assert.equal(
              await savedNotice.evaluate((element) => {
                const probe = document.createElement("div");
                probe.style.backgroundColor = "var(--forgia-panel)";
                document.body.append(probe);
                const matches =
                  getComputedStyle(element).backgroundColor ===
                  getComputedStyle(probe).backgroundColor;
                probe.remove();
                return matches;
              }),
              true,
              "Notification uses the selected theme surface",
            );
            assert.equal(
              (await (await context.request.get(base + "/api/identity")).json())
                .instanceName,
              "Studio aggiornato",
            );
            await page.screenshot({
              path: ".data/test-artifacts/impostazioni.png",
              fullPage: true,
            });
            await setColorMode(page, "dark");
            await page.locator("html.dark").waitFor();
            await page.screenshot({
              path: ".data/test-artifacts/impostazioni-scure.png",
              fullPage: true,
            });
            await savedNotice.waitFor({ state: "hidden", timeout: 10000 });
            await page
              .getByRole("navigation", { name: "Navigazione principale" })
              .getByRole("link", { name: "Inviti", exact: true })
              .click();
            await page
              .getByRole("heading", { name: "Scadenza degli inviti" })
              .waitFor();
            await page.screenshot({
              path: ".data/test-artifacts/inviti-dark.png",
              fullPage: true,
            });
            await setColorMode(page, "light");
            await page.screenshot({
              path: ".data/test-artifacts/inviti-light.png",
              fullPage: true,
            });
            const invitationsViewport = page.viewportSize();
            await page.setViewportSize({ width: 375, height: 900 });
            assert.ok(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            );
            await page.screenshot({
              path: ".data/test-artifacts/inviti-mobile.png",
              fullPage: true,
            });
            if (invitationsViewport)
              await page.setViewportSize(invitationsViewport);
            await setColorMode(page, "dark");
            await page
              .getByRole("checkbox", {
                name: "Usa SMTP dedicato per questa organizzazione",
                exact: true,
              })
              .check();
            await page
              .getByLabel("Server SMTP", { exact: true })
              .fill("mail.example.test");
            await page
              .getByLabel("Mittente email", { exact: true })
              .fill("fixture@example.test");
            await page
              .getByLabel("Password SMTP", { exact: true })
              .fill("browser-smtp-fixture");
            await page
              .getByRole("button", { name: "Mostra contenuto", exact: true })
              .click();
            assert.equal(
              await page
                .getByLabel("Password SMTP", { exact: true })
                .getAttribute("type"),
              "text",
            );
            await page
              .getByRole("button", { name: "Nascondi contenuto", exact: true })
              .click();
            await page
              .getByRole("button", { name: "Salva SMTP", exact: true })
              .click();
            await page
              .getByText(
                "Password salvata. Lascia il campo vuoto per conservarla.",
                { exact: true },
              )
              .waitFor();
            assert.equal(
              await page
                .getByLabel("Password SMTP", { exact: true })
                .inputValue(),
              "",
            );
            await page.screenshot({
              path: ".data/test-artifacts/impostazioni-inviti-smtp.png",
              fullPage: true,
            });
            await page
              .getByRole("checkbox", {
                name: "Rimuovi la password salvata",
                exact: true,
              })
              .check();
            await page
              .getByRole("checkbox", {
                name: "Usa SMTP dedicato per questa organizzazione",
                exact: true,
              })
              .uncheck();
            const smtpSaved = page.waitForResponse(
              (r) =>
                r.request().method() === "PUT" &&
                new URL(r.url()).pathname === "/api/admin/smtp",
            );
            await page
              .getByRole("button", { name: "Salva SMTP", exact: true })
              .click();
            const smtpConfirmation = page.getByRole("dialog", {
              name: "Rimuovi la password salvata",
            });
            await smtpConfirmation
              .getByLabel("Per confermare, inserisci:")
              .fill("RIMUOVI");
            await smtpConfirmation
              .getByRole("button", { name: "Rimuovi", exact: true })
              .click();
            assert.equal((await smtpSaved).status(), 200);
            await page
              .getByRole("navigation", { name: "Navigazione principale" })
              .getByRole("link", { name: "Profilo", exact: true })
              .click();
            const accountTrigger = page.getByRole("button", {
              name: "Menu account",
              exact: true,
            });
            await accountTrigger.focus();
            await accountTrigger.press("Enter");
            await page.getByRole("menu").waitFor();
            await page.screenshot({
              path: ".data/test-artifacts/menu-account.png",
              fullPage: true,
              animations: "disabled",
            });
            await page.keyboard.press("Escape");
            assert.ok(
              await accountTrigger.evaluate(
                (el) => el === document.activeElement,
              ),
              "Closing the account menu restores focus",
            );
            await accountTrigger.press("Enter");
            await page
              .getByRole("menuitem", { name: "Profilo", exact: true })
              .press("Enter");
            await page
              .getByRole("heading", { name: "Profilo", exact: true })
              .waitFor();
            assert.ok(
              (await page.locator("main").innerText()).includes(
                "anna@example.test",
              ),
            );
            await setColorMode(page, "dark");
            await page.reload();
            await page.locator("html.dark").waitFor();
            assert.equal(
              (await context.cookies()).find(
                (cookie) => cookie.name === "forgia-color-mode",
              )?.value,
              "dark",
            );
            await setColorMode(page, "light");

            await page
              .getByRole("navigation", { name: "Navigazione principale" })
              .getByRole("link", { name: "Utenti", exact: true })
              .click();
            const invitedContext = await browser.newContext({
              viewport: { width: 390, height: 844 },
              colorScheme: "dark",
            });
            diagnostics.attach(invitedContext);
            invitedContext.setDefaultTimeout(12000);
            const invited = await invitedContext.newPage();
            await invited.goto(invite);
            await invited.getByLabel("Email invitata").waitFor();
            await setColorMode(invited, "light");
            await invited.locator("html.light").waitFor();
            await invited.screenshot({
              path: ".data/test-artifacts/invito-mobile-chiaro.png",
              fullPage: true,
            });
            await setColorMode(invited, "dark");
            assert.equal(
              await invited.getByLabel("Email invitata").inputValue(),
              "luca@example.test",
            );
            assert.equal(new URL(invited.url()).hash, "");
            await invited
              .getByLabel("Il tuo nome", { exact: true })
              .fill("Luca");
            await invited.getByLabel("Scegli una password").fill(password);
            await invited.getByLabel("Conferma password").fill(password);
            await invited
              .getByRole("button", { name: "Accetta invito e continua" })
              .click();
            await invited
              .getByRole("heading", { name: "Configura l’app autenticatore" })
              .waitFor();
            const memberAuthenticator = await enroll(invited);
            await invited
              .getByRole("heading", { name: "Dashboard", exact: true })
              .waitFor();
            await invited.setViewportSize({ width: 320, height: 844 });
            await invited
              .getByRole("button", { name: "Menu account", exact: true })
              .click();
            const mobileMenu = await invited.getByRole("menu").boundingBox();
            assert.ok(
              mobileMenu &&
                mobileMenu.x >= 0 &&
                mobileMenu.x + mobileMenu.width <= 320,
              "Account menu fits a narrow viewport",
            );
            await invited.screenshot({
              path: ".data/test-artifacts/menu-account-mobile.png",
              fullPage: true,
              animations: "disabled",
            });
            await invited
              .getByRole("menuitem", { name: "Profilo", exact: true })
              .click();
            await invited
              .getByRole("heading", { name: "Profilo", exact: true })
              .waitFor();
            assert.ok(
              (await invited.locator("main").innerText()).includes(
                "luca@example.test",
              ),
            );
            assert.ok(
              !(await invited.locator("main").innerText()).includes(
                "anna@example.test",
              ),
            );
            await accountItem(invited, "Aspetto");
            await invited
              .getByRole("dialog", { name: "Aspetto", exact: true })
              .waitFor();
            await invited
              .getByRole("tab", { name: "Lingua", exact: true })
              .click();
            await invited
              .getByRole("button", { name: "Lingua", exact: true })
              .waitFor();
            await invited.keyboard.press("Escape");
            await invited.getByRole("dialog").waitFor({ state: "hidden" });

            assert.equal(
              await invited
                .getByRole("link", { name: "Organizzazione", exact: true })
                .count(),
              0,
            );
            await invited
              .getByRole("navigation", { name: "Navigazione principale" })
              .getByRole("link", { name: "Dashboard", exact: true })
              .click();
            assert.ok(
              await invited.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            );
            assert.equal(
              (
                await invitedContext.request.get(base + "/api/admin/overview")
              ).status(),
              403,
            );
            await verifyAccessBrowser(page, invited, base);
            await verifyClientsBrowser(page, invited, base);
            await verifyProjectsBrowser(page, invited, base, diagnostics);
            await verifyPreferencesBrowser(page, invited, base, diagnostics);
            await verifyCompaniesBrowser(page, invited, base);
            await verifyMonitorMetricsBrowser(page, base);
            await verifyImplementationsBrowser(page, base, db);
            await page.goto(base + "/users");
            const readsBeforeReload = overviewReads;
            await page.reload();
            const memberRow = page
              .getByRole("table", { name: "Utenti", exact: true })
              .getByRole("row")
              .filter({ hasText: "luca@example.test" });
            await memberRow.waitFor();
            assert.equal(
              overviewReads,
              readsBeforeReload,
              "SSR data hydrates without a duplicate browser request",
            );
            const serverHtml = await (
              await context.request.get(base + "/users")
            ).text();
            assert.ok(
              !serverHtml.includes(new URL(invite).hash.slice(1)),
              "Personal invitation tokens must not enter the SSR payload",
            );
            await memberRow
              .getByRole("button", { name: "Ruoli", exact: true })
              .click();
            let personEditor = page.getByRole("dialog");
            await personEditor
              .getByRole("button", { name: "Ruoli assegnati" })
              .click();
            await page
              .getByRole("option", {
                name: "Amministratore di ForgIA",
                exact: true,
              })
              .click();
            await page.keyboard.press("Escape");
            await personEditor
              .getByRole("button", { name: "Annulla", exact: true })
              .click();
            await personEditor.waitFor({ state: "hidden" });
            const setInstallationAdmin = async (enabled: boolean) => {
              await memberRow
                .getByRole("button", { name: "Ruoli", exact: true })
                .click();
              personEditor = page.getByRole("dialog");
              await personEditor
                .getByRole("button", { name: "Ruoli assegnati" })
                .click();
              const installationAdmin = page.getByRole("option", {
                name: "Amministratore di ForgIA",
                exact: true,
              });
              const selected =
                (await installationAdmin.getAttribute("aria-selected")) ===
                "true";
              if (selected !== enabled) await installationAdmin.click();
              await page.keyboard.press("Escape");
              await personEditor
                .getByRole("button", { name: "Salva ruoli", exact: true })
                .click();
              const roleConfirmation = page.getByRole("dialog", {
                name: "Confermare le modifiche ai ruoli?",
              });
              await roleConfirmation
                .getByRole("button", { name: "Conferma modifica" })
                .click();
              await roleConfirmation.waitFor({ state: "hidden" });
            };
            await setInstallationAdmin(true);
            await memberRow.getByText("Amministratore di ForgIA").waitFor();
            await setInstallationAdmin(false);
            await memberRow.getByText("Utente", { exact: true }).waitFor();
            await page.goto(base + "/monitor");
            await page
              .getByRole("heading", { name: "Monitor", exact: true, level: 1 })
              .waitFor();
            await page
              .getByRole("table", { name: "Log", exact: true })
              .waitFor();
            await page
              .getByRole("button", {
                name: "Ambito del registro",
                exact: true,
              })
              .click();
            await page
              .getByRole("option", { name: "Installazione", exact: true })
              .click();
            await page
              .getByRole("button", {
                name: "Ambito del registro",
                exact: true,
              })
              .click();
            await page
              .getByRole("option", {
                name: "Organizzazione selezionata",
                exact: true,
              })
              .click();
            const newestDiagnosticRef = randomUUID();
            const olderDiagnosticRef = randomUUID();
            const orderingDetails = (summary: string) =>
              encryptValue(
                JSON.stringify({
                  schemaVersion: 2,
                  kind: "handled",
                  summary,
                  category: "test",
                  operation: { area: "test", name: "diagnostics.order" },
                }),
                "diagnostic",
                "installation",
              );
            await db.query(
              "INSERT INTO public.forgia_diagnostic(source,reference_id,event,created_at,details_encrypted) VALUES('server',$1,'diagnostic-order-new',now() + interval '1 minute',$2)",
              [newestDiagnosticRef, orderingDetails("Evento più recente")],
            );
            await db.query(
              "INSERT INTO public.forgia_diagnostic(source,reference_id,event,created_at,details_encrypted) VALUES('server',$1,'diagnostic-order-old',now() - interval '1 minute',$2)",
              [olderDiagnosticRef, orderingDetails("Evento meno recente")],
            );
            const orderedDiagnostics = await context.request.get(
              `${base}/api/admin/diagnostics?page=1&pageSize=10&source=server`,
            );
            assert.equal(
              orderedDiagnostics.status(),
              200,
              await orderedDiagnostics.text(),
            );
            const orderedPayload = await orderedDiagnostics.json();
            assert.equal(
              orderedPayload.items[0].referenceId,
              newestDiagnosticRef,
            );
            assert.equal(
              orderedPayload.items[1].referenceId,
              olderDiagnosticRef,
            );
            const uiDiagnosticRef = randomUUID();
            const uiDiagnosticCorrelation = randomUUID();
            await db.query(
              "INSERT INTO public.forgia_diagnostic(source,reference_id,event,details_encrypted) VALUES('server',$1,'server-error',$2)",
              [
                uiDiagnosticRef,
                encryptValue(
                  JSON.stringify({
                    schemaVersion: 2,
                    kind: "unexpected",
                    summary:
                      "api.request DB 42P01 [database] — relation forgia_missing does not exist",
                    category: "database",
                    correlationId: uiDiagnosticRef,
                    parentCorrelationId: uiDiagnosticCorrelation,
                    appVersion: "0.1.0",
                    environment: "production",
                    operation: {
                      area: "projects",
                      name: "projects.create",
                      step: "insert",
                      durationMs: 42,
                    },
                    request: {
                      method: "POST",
                      route: "/api/projects",
                      path: "/api/projects",
                      requestId: uiDiagnosticRef,
                      organizationId: null,
                      organizationScope: "installation",
                      actorType: "user",
                      query: { page: 1 },
                    },
                    input: {
                      fields: {
                        clientId: uiDiagnosticCorrelation,
                        confirmed: true,
                      },
                      omitted: [
                        { field: "description", reason: "free-text-or-url" },
                      ],
                    },
                    database: {
                      code: "42P01",
                      severity: "ERROR",
                      schema: "public",
                      table: "forgia_missing",
                    },
                    error: {
                      name: "DatabaseError",
                      message: "relation forgia_missing does not exist",
                      code: "42P01",
                      stackStatus: "captured",
                      frames: [
                        {
                          location:
                            ".output/server/chunks/routes/api/projects.mjs:88:12",
                          fn: "createProject",
                          origin: "app",
                        },
                      ],
                      causes: [
                        {
                          name: "Error",
                          message: "underlying table missing",
                          code: "42P01",
                        },
                      ],
                    },
                  }),
                  "diagnostic",
                  "installation",
                ),
              ],
            );
            await page.getByRole("tab", { name: "Log tecnici" }).click();
            await page
              .getByRole("button", { name: "Attiva Log tecnici" })
              .click();
            await page
              .getByRole("table", { name: "Log tecnici", exact: true })
              .waitFor();
            const technicalSearch = page.getByLabel("Cerca nei log tecnici", {
              exact: true,
            });
            await technicalSearch.fill(uiDiagnosticRef);
            await technicalSearch.press("Enter");
            const diagnosticRow = page
              .getByRole("table", { name: "Log tecnici", exact: true })
              .getByRole("row")
              .filter({ hasText: uiDiagnosticRef });
            await diagnosticRow.waitFor();
            await diagnosticRow
              .getByText("Eccezione imprevista", { exact: true })
              .waitFor();
            await diagnosticRow
              .getByText(".output/server/chunks/routes/api/projects.mjs:88:12")
              .waitFor();
            await page.screenshot({
              path: ".data/test-artifacts/monitor-log-tecnici.png",
              fullPage: true,
            });
            await diagnosticRow
              .getByRole("button", { name: "Ispeziona", exact: true })
              .click();
            const detailModal = page.getByRole("dialog");
            await detailModal.waitFor();
            await detailModal
              .getByText("relation forgia_missing does not exist", {
                exact: true,
              })
              .waitFor();
            await detailModal
              .getByText("projects · projects.create (insert)")
              .waitFor();
            await detailModal
              .getByText("description — free-text-or-url", { exact: true })
              .waitFor();
            await page.screenshot({
              path: ".data/test-artifacts/monitor-log-tecnici-dettaglio.png",
              fullPage: true,
            });
            await detailModal
              .getByRole("button", { name: "Chiudi", exact: true })
              .first()
              .click();
            await detailModal.waitFor({ state: "hidden" });

            // Trigger a real SMTP failure through the live API and inspect it in Monitor → Log tecnici.
            const smtpState = await (
              await context.request.get(base + "/api/admin/smtp")
            ).json();
            assert.equal(
              (
                await context.request.put(base + "/api/admin/smtp", {
                  headers: { Origin: base },
                  data: {
                    enabled: true,
                    host: "127.0.0.1",
                    port: 19999,
                    secure: false,
                    username: "",
                    password: "",
                    clearPassword: false,
                    sender: "noreply@forgia.invalid",
                    revision: smtpState.revision,
                  },
                })
              ).status(),
              200,
            );
            const failedInviteRes = await context.request.post(
              base + "/api/admin/invitations",
              {
                headers: { Origin: base },
                data: {
                  email: "smtp-failure-check@example.test",
                  delivery: "email",
                },
              },
            );
            assert.equal(failedInviteRes.status(), 201);
            const failedInviteBody = await failedInviteRes.json();
            assert.equal(failedInviteBody.emailStatus, "failed");
            assert.equal(
              (
                await context.request.put(base + "/api/admin/smtp", {
                  headers: { Origin: base },
                  data: {
                    enabled: false,
                    host: "",
                    port: 587,
                    secure: false,
                    username: "",
                    password: "",
                    clearPassword: false,
                    sender: "",
                    revision: smtpState.revision + 1,
                  },
                })
              ).status(),
              200,
            );

            await page
              .getByRole("button", {
                name: "Tipo di evento tecnico",
                exact: true,
              })
              .click();
            await page
              .getByRole("option", { name: "Errore gestito", exact: true })
              .click();
            await technicalSearch.fill(failedInviteBody.invitation.id);
            await technicalSearch.press("Enter");
            const smtpRow = page
              .getByRole("table", { name: "Log tecnici", exact: true })
              .getByRole("row")
              .filter({ hasText: failedInviteBody.invitation.id });
            await smtpRow.waitFor();
            await smtpRow
              .getByText("Errore gestito", { exact: true })
              .waitFor();
            await smtpRow.getByText("POST /api/admin/invitations").waitFor();
            await smtpRow
              .getByRole("button", { name: "Ispeziona", exact: true })
              .click();
            const smtpModal = page.getByRole("dialog");
            await smtpModal.waitFor();
            await smtpModal
              .getByText("email · invitation.email (smtp.send)")
              .waitFor();
            await smtpModal
              .getByText("link — contains-invitation-token", { exact: true })
              .waitFor();
            assert.ok(
              !(await smtpModal.innerText()).includes(
                "smtp-failure-check@example.test",
              ),
              "PII email must be redacted from technical log modal",
            );
            await smtpModal
              .getByRole("button", { name: "Chiudi", exact: true })
              .first()
              .click();
            await smtpModal.waitFor({ state: "hidden" });

            // Verify a real handled Git failure recorded earlier during verifyRepositories.
            await technicalSearch.fill("git-operation-failed");
            await technicalSearch.press("Enter");
            const gitRow = page
              .getByRole("table", { name: "Log tecnici", exact: true })
              .getByRole("row")
              .filter({ hasText: "git.probe" })
              .first();
            await gitRow.waitFor();
            await page.waitForFunction(
              () =>
                new URLSearchParams(location.search).get("section") ===
                  "technical" &&
                new URLSearchParams(location.search).get("kind") ===
                  "handled" &&
                new URLSearchParams(location.search).get("q") ===
                  "git-operation-failed",
            );
            await page.reload();
            await page
              .getByRole("table", { name: "Log tecnici", exact: true })
              .getByRole("row")
              .filter({ hasText: "git.probe" })
              .first()
              .waitFor();
            assert.equal(
              await technicalSearch.inputValue(),
              "git-operation-failed",
            );
            await gitRow
              .getByRole("button", { name: "Ispeziona", exact: true })
              .click();
            const gitModal = page.getByRole("dialog");
            await gitModal.waitFor();
            await gitModal
              .getByText("url — repository-url-encrypted-omitted", {
                exact: true,
              })
              .waitFor();
            await gitModal
              .getByRole("button", { name: "Chiudi", exact: true })
              .first()
              .click();
            await gitModal.waitFor({ state: "hidden" });
            await page.goto(base + "/invitations");
            await page
              .getByRole("heading", { name: "Inviti", exact: true, level: 1 })
              .waitFor();
            await page
              .getByRole("button", { name: "Invita", exact: true })
              .waitFor();
            await page.goto(base + "/");
            await page
              .getByRole("heading", {
                name: "Dashboard",
                exact: true,
                level: 1,
              })
              .waitFor();
            assert.equal(new URL(page.url()).pathname, "/");
            await verifyRecoveryBrowser(
              page,
              base,
              diagnostics,
              password,
              totp,
              memberAuthenticator,
            );
            await accountItem(page, "Esci");
            await page.waitForURL(base + "/login");
            await page.getByRole("heading", { name: "Accedi" }).waitFor();
            await verifyIdentityBeforeHydration(page);
            await page
              .getByLabel("Email", { exact: true })
              .fill("anna@example.test");
            await page.getByLabel("Password", { exact: true }).fill(password);
            await page
              .getByRole("button", { name: "Continua", exact: true })
              .click();
            await page
              .getByRole("heading", { name: "Verifica la tua identità" })
              .waitFor();
            await page
              .getByLabel("Codice a 6 cifre")
              .fill(totp(adminAuthenticator));
            await page
              .getByRole("button", { name: "Verifica e accedi" })
              .click();
            await page.getByRole("heading", { name: "Dashboard" }).waitFor();
            await page
              .getByRole("heading", { name: "Progetti attivi" })
              .waitFor();
            const heldIdentity = Promise.withResolvers<void>();
            const releaseIdentity = Promise.withResolvers<void>();
            let holdNextIdentity = true;
            await page.route("**/api/identity", async (route) => {
              if (!holdNextIdentity) return route.continue();
              holdNextIdentity = false;
              const response = await route.fetch();
              heldIdentity.resolve();
              await releaseIdentity.promise;
              await route.fulfill({ response });
            });
            await accountItem(page, "Sicurezza");
            await heldIdentity.promise;
            await verifyRecoveryBrowser(
              page,
              base,
              diagnostics,
              password,
              totp,
              memberAuthenticator,
            );
            await accountItem(page, "Esci");
            await page.waitForURL(base + "/login");
            await page.getByRole("heading", { name: "Accedi" }).waitFor();
            const readsBeforeMember = overviewReads;
            await page
              .getByLabel("Email", { exact: true })
              .fill("luca@example.test");
            await page.getByLabel("Password", { exact: true }).fill(password);
            await page
              .getByRole("button", { name: "Continua", exact: true })
              .click();
            await page
              .getByLabel("Codice a 6 cifre")
              .fill(totp(memberAuthenticator));
            await page
              .getByRole("button", { name: "Verifica e accedi" })
              .click();
            await page
              .getByRole("heading", { name: "Dashboard", exact: true })
              .waitFor();
            releaseIdentity.resolve();
            await page.waitForLoadState("networkidle");
            await page.unroute("**/api/identity");
            assert.equal(
              overviewReads,
              readsBeforeMember,
              "A different person never reuses or fetches the administrator query",
            );
            assert.equal(
              await page
                .getByRole("link", { name: "Utenti", exact: true })
                .count(),
              0,
            );
            assert.ok(
              !(await page.locator("main").innerText()).includes(
                "anna@example.test",
              ),
              "Previous account data must be absent after logout",
            );
            await page.goto(base + "/users");
            await page
              .getByRole("heading", { name: "Dashboard", exact: true })
              .waitFor();
            assert.equal(new URL(page.url()).pathname, "/");
            await page.goto(base + "/settings");
            await page
              .getByRole("heading", { name: "Dashboard", exact: true })
              .waitFor();
            assert.equal(new URL(page.url()).pathname, "/");
            assert.equal(
              await page.getByLabel("Durata dei nuovi inviti (ore)").count(),
              0,
            );
            assert.ok(
              !(await (await context.request.get(base + "/")).text()).includes(
                "anna@example.test",
              ),
              "SSR caches must be isolated between people",
            );
            diagnostics.assertClean();
            assert.deepEqual(
              externalRequests,
              [],
              "Fonts and icons must load from the installation, without external services",
            );
          } finally {
            await browser.close();
          }
        },
      );
    } finally {
      await Promise.all([
        admin.dispose(),
        stale.dispose(),
        member.dispose(),
        anonymous.dispose(),
        db.end(),
      ]);
      const { closeDatabases } = await import("../../server/lib/database");
      await closeDatabases();
    }
  },
);
