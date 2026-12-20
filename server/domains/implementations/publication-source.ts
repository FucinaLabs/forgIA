import type pg from "pg";
import { decryptValue, repositoryIdentity } from "../../lib/encryption";
import { fail } from "../../lib/security";
import { repositoryUrl } from "../repositories/url";
import type { StoredImplementationRepoRow } from "./store";

type Link = Pick<StoredImplementationRepoRow, "id" | "repository_id">;
type Source = {
  revision: number;
  id: string;
  repository_id: string;
  identity_hash: string;
  url_encrypted: Buffer;
  username: string;
  visibility: "private" | "public";
  token_encrypted: Buffer | null;
};

function destinationChanged(): never {
  fail(
    409,
    "La destinazione Git non corrisponde alla clonazione. Verifica il repository prima di pubblicare.",
  );
}

// Run under the project lock. Only resolve credentials once the original
// organization, project, link, URL and base branch have all been verified.
export async function publicationSources(
  db: pg.PoolClient,
  orgId: string,
  projectId: string,
  implementationId: string,
  targets: Link[],
) {
  const sources = await db.query<Source>(
    `SELECT link.id, link.repository_id, k.identity_hash, r.url_encrypted,
            r.revision,r.visibility, r.username, r.token_encrypted
     FROM forgia_implementation_repo link
     JOIN forgia_implementation i ON i.id=link.implementation_id
     JOIN forgia_repository r ON r.id=link.repository_id AND r.project_id=i.project_id
     JOIN public.forgia_repository_key k ON k.id=r.id AND k.organization_id=$1
     WHERE i.project_id=$2 AND i.id=$3 AND link.id=ANY($4::uuid[])
       AND link.source_identity_hash=k.identity_hash
       AND link.base_branch=r.reference_branch AND link.repository_revision<=r.revision`,
    [orgId, projectId, implementationId, targets.map((target) => target.id)],
  );
  const byId = new Map(sources.rows.map((source) => [source.id, source]));
  return targets.map((target) => {
    const row = byId.get(target.id);
    if (!row || row.repository_id !== target.repository_id)
      destinationChanged();
    const scope = `${orgId}:${row.repository_id}`;
    const url = decryptValue(row.url_encrypted, "git-url", scope);
    const parsed = repositoryUrl(url);
    if (
      parsed.url !== url ||
      repositoryIdentity(parsed.identity) !== row.identity_hash
    )
      destinationChanged();
    return { row, url, scope };
  });
}

export async function publicationCredentials(
  db: pg.PoolClient,
  orgId: string,
  projectId: string,
  implementationId: string,
  target: Link,
  transient?: { username: string; token: string },
) {
  const [source] = await publicationSources(
    db,
    orgId,
    projectId,
    implementationId,
    [target],
  );
  if (!source) destinationChanged();
  const { row, url, scope } = source;
  if (row.token_encrypted) {
    return {
      revision: row.revision,
      url,
      username: row.username,
      token: decryptValue(row.token_encrypted, "git-token", scope),
    };
  }
  if (transient)
    return {
      revision: row.revision,
      url,
      username: transient.username,
      token: transient.token,
    };
  if (row.visibility === "private") {
    fail(
      422,
      "Inserisci un token Git temporaneo per il repository privato privo di credenziali salvate.",
    );
  }
  return { revision: row.revision, url, username: "", token: "" };
}
