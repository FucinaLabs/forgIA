import { actionLabels } from "../../../shared/audit/actions";
import english from "../../../shared/i18n/en.json";
import { getDatabase, getRootDatabase } from "../../lib/database";
import type { AuditLog } from "../../../shared/types/audit";

// Callers authorize the scope before selecting a database. Never return raw details.
export async function readAuditLog(
  scope: "company" | "installation",
  page: number,
  filters: {
    pageSize?: number;
    q?: string;
    actor?: string;
    target?: string;
    action?: string;
    from?: string;
    to?: string;
  } = {},
): Promise<AuditLog> {
  const pageSize = filters.pageSize ?? 50;
  const installation = scope === "installation";
  const db = installation ? getRootDatabase() : getDatabase();
  const roleTarget =
    "CASE WHEN a.action LIKE 'access.profile.capability.%' OR a.action LIKE 'project.profile.capability.%' OR a.action IN ('role.created','role.updated') THEN coalesce(gp.name,pp.name) END";
  const targetExpression = installation
    ? "coalesce(t.email,a.target_id,'')"
    : `coalesce(${roleTarget},t.email,i.email,c.name,p.name,s.name,a.target_id,'')`;
  const search = filters.q || "";
  const codes = Object.entries(actionLabels)
    .filter(([code, label]) =>
      `${code} ${label} ${(english as Record<string, string>)[label] || ""}`
        .toLowerCase()
        .includes(search.toLowerCase()),
    )
    .map(([code]) => code);
  const result = await db.query(
    `
    WITH filtered AS (SELECT a.id::text, a.action, u.email AS actor,
      ${targetExpression} AS target,
      a.created_at AS "createdAt",
      ${installation ? 'NULL::text AS "capabilityId", NULL::text AS "profileName", NULL::boolean AS "profileCustomName"' : `a.details->>'capabilityId' AS "capabilityId", coalesce(gp.name,pp.name) AS "profileName", coalesce(gp.custom_name,pp.custom_name) AS "profileCustomName"`}
    FROM ${installation ? "public.forgia_installation_audit" : "forgia_audit"} a
    LEFT JOIN ${installation ? 'public."user"' : '"user"'} u ON u.id=a.actor_id
    LEFT JOIN ${installation ? 'public."user"' : '"user"'} t ON t.id=a.target_id
    ${installation ? "" : "LEFT JOIN forgia_invitation i ON i.id::text=a.target_id"}
    ${
      installation
        ? ""
        : `LEFT JOIN forgia_client c ON c.id::text=a.target_id AND a.action LIKE 'client.%'
    LEFT JOIN forgia_project p ON p.id::text=a.target_id AND (a.action LIKE 'project.%' OR a.action IN ('ticketing.connected','ticketing.disconnected'))
    LEFT JOIN forgia_ticketing_system s ON s.id::text=a.target_id AND a.action LIKE 'ticketing.%'`
    }
    ${
      installation
        ? ""
        : `LEFT JOIN forgia_global_profile gp ON (a.action LIKE 'access.%' OR (a.action IN ('role.created','role.updated') AND a.details->>'scope'='company')) AND gp.id=coalesce(a.details->>'profileId', CASE WHEN a.action LIKE 'access.profile.capability.%' OR a.action IN ('role.created','role.updated') THEN a.target_id END)
    LEFT JOIN forgia_project_profile pp ON (a.action LIKE 'project.%' OR (a.action IN ('role.created','role.updated') AND a.details->>'scope'='project')) AND pp.id=coalesce(a.details->>'profileId', CASE WHEN a.action LIKE 'project.profile.capability.%' OR a.action IN ('role.created','role.updated') THEN a.target_id END)`
    }
    WHERE strpos(lower(coalesce(u.email,'')),lower($2))>0
      AND strpos(lower(${targetExpression}),lower($3))>0
      AND ($4='' OR a.action=$4)
      AND ($5::date IS NULL OR a.created_at >= $5::date::timestamp AT TIME ZONE 'UTC')
      AND ($6::date IS NULL OR a.created_at < ($6::date+1)::timestamp AT TIME ZONE 'UTC')
      AND ($7='' OR strpos(lower(coalesce(u.email,'') || ' ' || ${targetExpression} || ' ' || a.action),lower($7))>0 OR a.action=ANY($8::text[]))
    ), page_rows AS (SELECT * FROM filtered ORDER BY id::bigint DESC LIMIT $9 OFFSET $1)
    SELECT coalesce((SELECT json_agg(page_rows) FROM page_rows),'[]'::json) AS items,
      (SELECT count(*)::int FROM filtered) AS total
  `,
    [
      (page - 1) * pageSize,
      filters.actor || "",
      filters.target || "",
      filters.action || "",
      filters.from || null,
      filters.to || null,
      search,
      codes,
      pageSize,
    ],
  );
  return {
    items: result.rows[0].items,
    total: result.rows[0].total,
    pageSize,
    page,
    hasMore: page * pageSize < result.rows[0].total,
  };
}
