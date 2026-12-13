import type pg from "pg";
import { systemRoleCatalog } from "../../../shared/access/system-roles";
import type {
  EffectiveCapability,
  GlobalCapabilityId,
} from "../../../shared/access/catalog";
import { globalCapabilityIds } from "../../../shared/access/catalog";
import type {
  AccessOverview,
  PersonAccessInput,
  ProfileAccessInput,
} from "../../../shared/types/access";
import { getDatabase, transaction } from "../../lib/database";
import { fail } from "../../lib/security";

type Database = pg.Pool | pg.PoolClient;

interface RoleFacts {
  isAdmin: boolean;
  hasClients: boolean;
  hasProjects: boolean;
}

// One projection for individual checks and bulk overviews; no per-person reads.
const roleFactsSql = `CROSS JOIN LATERAL (
  SELECT EXISTS(SELECT 1 FROM forgia_client_manager WHERE person_id=u.id) AS manager,
    EXISTS(SELECT 1 FROM forgia_project_participation WHERE person_id=u.id) AS participant
) roles`;

function effectiveAccess(facts: RoleFacts): EffectiveCapability[] {
  return globalCapabilityIds.map((capabilityId) => {
    const allowed =
      facts.isAdmin ||
      (capabilityId === "clients.view" && facts.hasClients) ||
      ((capabilityId === "projects.view" ||
        capabilityId === "integrations.view") &&
        facts.hasProjects);
    return {
      capabilityId,
      allowed,
      reason: allowed ? "administrator" : "none",
      profiles: [],
      override: null,
    };
  });
}

export async function readGlobalAccess(
  personId: string,
  database: Database = getDatabase(),
) {
  const row = (
    await database.query<RoleFacts>(
      `
    SELECT u."isAdmin", (roles.manager OR roles.participant) AS "hasClients",
      (roles.manager OR roles.participant) AS "hasProjects"
    FROM "user" u ${roleFactsSql} WHERE u.id=$1`,
      [personId],
    )
  ).rows[0];
  return row ? effectiveAccess(row) : [];
}

export async function assertGlobalCapability(
  database: Database,
  personId: string,
  capabilityId: GlobalCapabilityId,
) {
  if (
    !(await readGlobalAccess(personId, database)).some(
      (value) => value.capabilityId === capabilityId && value.allowed,
    )
  )
    fail(403, "Il tuo ruolo non consente questa operazione.");
}

export async function accessOverview(
  database = getDatabase(),
): Promise<AccessOverview> {
  return transaction(async (client) => {
    await client.query(
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    const rows = (
      await client.query<
        Omit<AccessOverview["people"][number], "effective"> & RoleFacts
      >(`
      SELECT u.id,u.name,u.email,u."isAdmin",u."isInstallationAdmin",COALESCE(s.revision,0) AS revision,
        '[]'::jsonb AS "profileIds",'[]'::jsonb AS overrides,
        (roles.manager OR roles.participant) AS "hasClients",
        (roles.manager OR roles.participant) AS "hasProjects",
        to_jsonb(array_remove(ARRAY[
          CASE WHEN u."isInstallationAdmin" THEN 'system-installation-admin' END,
          CASE WHEN u."isAdmin" AND NOT u."isInstallationAdmin" THEN 'system-company-admin' END,
          CASE WHEN roles.manager THEN 'system-client-manager' END,
          CASE WHEN EXISTS(SELECT 1 FROM forgia_project_person WHERE person_id=u.id AND is_project_admin) THEN 'system-project-admin' END,
          CASE WHEN EXISTS(SELECT 1 FROM forgia_project_participation part JOIN forgia_project_person pp USING(project_id,person_id) WHERE part.person_id=u.id AND NOT pp.is_project_admin) THEN 'system-participant' END
        ],NULL)) AS "roleLabels"
      FROM "user" u ${roleFactsSql} LEFT JOIN forgia_global_access_state s ON s.person_id=u.id
      WHERE u.id NOT LIKE 'preview:%' ORDER BY lower(u.name),u.id`)
    ).rows;
    const people = rows.map(({ hasClients, hasProjects, ...person }) => ({
      ...person,
      effective: effectiveAccess({
        isAdmin: person.isAdmin,
        hasClients,
        hasProjects,
      }),
      roleLabels: systemRoleCatalog
        .filter((role) => person.roleLabels?.includes(role.id))
        .map((role) => role.name),
    }));
    return { profiles: [], people, audit: [] };
  }, database);
}

export async function updatePersonAccess(
  _actorId: string,
  _personId: string,
  _input: PersonAccessInput,
) {
  fail(410, "Le capability personali sono state rimosse. Assegna un ruolo.");
}

export async function updateProfileAccess(
  _actorId: string,
  _profileId: string,
  _input: ProfileAccessInput,
) {
  fail(410, "Le capability configurabili sono state rimosse.");
}
