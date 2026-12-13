import type {
  FavoriteItem,
  FavoriteList,
  FavoriteMutationInput,
} from "../../../shared/types/favorites";
import { transaction } from "../../lib/database";
import { fail } from "../../lib/security";
import { clientVisibleSql, readClient } from "../clients/service";
import { projectVisible, readProject } from "../projects/policy";

export function listFavorites(actorId: string): Promise<FavoriteList> {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const items = (
      await db.query<FavoriteItem>(
        `SELECT type, id, name, "clientName", "createdAt"
         FROM (
           SELECT
             'client'::text AS type,
             c.id::text AS id,
             c.name AS name,
             NULL::text AS "clientName",
             f.created_at AS "createdAt"
           FROM forgia_user_favorite f
           JOIN forgia_client c ON c.id = f.resource_id
           CROSS JOIN "user" actor
           WHERE f.user_id = $1
             AND f.resource_type = 'client'
             AND actor.id = $1
             AND c.deleted_at IS NULL
             AND ${clientVisibleSql}
           UNION ALL
           SELECT
             'project'::text AS type,
             p.id::text AS id,
             p.name AS name,
             c.name AS "clientName",
             f.created_at AS "createdAt"
           FROM forgia_user_favorite f
           JOIN forgia_project p ON p.id = f.resource_id
           JOIN forgia_client c ON c.id = p.client_id
           CROSS JOIN "user" u
           WHERE f.user_id = $1
             AND f.resource_type = 'project'
             AND u.id = $1
             AND p.deleted_at IS NULL
             AND c.deleted_at IS NULL
             AND ${projectVisible}
         ) visible_favorites
         ORDER BY "createdAt" DESC, type ASC, lower(name) ASC`,
        [actorId],
      )
    ).rows;
    return { items };
  });
}

export function setFavorite(
  actorId: string,
  input: FavoriteMutationInput,
): Promise<{ favorite: boolean }> {
  return transaction(async (db) => {
    if (input.favorite) {
      if (input.type === "client") {
        const client = await readClient(db, actorId, input.id);
        if (client.deletedAt)
          fail(400, "Non puoi aggiungere ai preferiti un cliente nel cestino.");
      } else {
        const project = await readProject(db, actorId, input.id);
        if (project.state === "trash")
          fail(
            400,
            "Non puoi aggiungere ai preferiti un progetto nel cestino.",
          );
      }
      await db.query(
        `INSERT INTO forgia_user_favorite (user_id, resource_type, resource_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [actorId, input.type, input.id],
      );
      return { favorite: true };
    }
    await db.query(
      `DELETE FROM forgia_user_favorite
       WHERE user_id = $1 AND resource_type = $2 AND resource_id = $3`,
      [actorId, input.type, input.id],
    );
    return { favorite: false };
  });
}
