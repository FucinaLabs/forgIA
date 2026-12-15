import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type pg from "pg";
export async function verifyTeamRetirement(db: pg.Pool) {
  const sql = await readFile(
    "server/database/migrations/011_remove_teams.sql",
    "utf8",
  );
  const connection = await db.connect();
  try {
    await connection.query("BEGIN");
    await connection.query("CREATE SCHEMA retirement_fixture");
    await connection.query("SET LOCAL search_path TO retirement_fixture");
    await connection.query(
      'CREATE TABLE "user"(id text PRIMARY KEY,"isAdmin" boolean DEFAULT false)',
    );
    for (const name of [
      "001_identity.sql",
      "002_global_access.sql",
      "003_clients.sql",
      "004_teams.sql",
      "005_projects.sql",
    ]) {
      let source = await readFile(`server/database/migrations/${name}`, "utf8");
      if (name.startsWith("001"))
        source = source.slice(source.indexOf("CREATE TABLE forgia_instance"));
      await connection.query(source);
    }
    const project = "00000000-0000-4000-8000-000000000101",
      client = "00000000-0000-4000-8000-000000000102",
      team = "00000000-0000-4000-8000-000000000103";
    await connection.query(`INSERT INTO "user"(id) VALUES ('direct'),('inherited');
    INSERT INTO forgia_global_access_state(person_id) VALUES('direct');
    INSERT INTO forgia_global_person_profile(person_id,profile_id) VALUES('direct','teams');
    INSERT INTO forgia_global_profile_capability(profile_id,capability_id) VALUES('teams','people.invite');
    INSERT INTO forgia_audit(action) VALUES('team.created');`);
    await connection.query(
      "INSERT INTO forgia_client(id,name) VALUES($1,'Fixture')",
      [client],
    );
    await connection.query(
      "INSERT INTO forgia_project(id,client_id,name) VALUES($1,$2,'Fixture')",
      [project, client],
    );
    await connection.query(
      "INSERT INTO forgia_team(id,name) VALUES($1,'Fixture')",
      [team],
    );
    await connection.query("INSERT INTO forgia_project_team VALUES($1,$2)", [
      project,
      team,
    ]);
    await connection.query(
      "INSERT INTO forgia_team_member VALUES($1,'inherited')",
      [team],
    );
    await connection.query(
      "INSERT INTO forgia_project_person(project_id,person_id,direct,is_project_admin) VALUES($1,'direct',true,true),($1,'inherited',false,true)",
      [project],
    );
    await connection.query(
      "INSERT INTO forgia_project_person_capability VALUES($1,'direct','project.archive','deny'),($1,'inherited','project.archive','allow')",
      [project],
    );
    await connection.query(
      "INSERT INTO forgia_project_person_profile VALUES($1,'direct','editor'),($1,'inherited','editor')",
      [project],
    );
    assert.equal(
      (await connection.query("SELECT * FROM forgia_project_participation"))
        .rowCount,
      2,
    );
    await connection.query(sql);
    assert.deepEqual(
      (
        await connection.query(
          "SELECT person_id FROM forgia_project_participation",
        )
      ).rows,
      [{ person_id: "direct" }],
    );
    assert.equal(
      (
        await connection.query(
          "SELECT forgia_project_has_capability($1,'inherited','project.update') AS allowed",
          [project],
        )
      ).rows[0].allowed,
      false,
    );
    assert.equal(
      (
        await connection.query(
          "SELECT forgia_project_has_capability($1,'direct','project.archive') AS allowed",
          [project],
        )
      ).rows[0].allowed,
      false,
    );
    assert.equal(
      (
        await connection.query(
          "SELECT forgia_project_has_capability($1,'direct','project.update') AS allowed",
          [project],
        )
      ).rows[0].allowed,
      true,
    );
    assert.equal(
      (await connection.query("SELECT * FROM forgia_project_person_capability"))
        .rowCount,
      1,
    );
    assert.equal(
      (await connection.query("SELECT * FROM forgia_project_person_profile"))
        .rowCount,
      1,
    );
    assert.equal(
      (await connection.query("SELECT * FROM forgia_project")).rowCount,
      1,
    );
    assert.equal((await connection.query('SELECT * FROM "user"')).rowCount, 2);
    assert.equal(
      (
        await connection.query(
          "SELECT * FROM forgia_audit WHERE action='team.created'",
        )
      ).rowCount,
      1,
    );
    assert.equal(
      (
        await connection.query(
          "SELECT * FROM forgia_global_capability WHERE id='teams.create'",
        )
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await connection.query(
          "SELECT name FROM forgia_global_profile WHERE id='teams'",
        )
      ).rows[0].name,
      "Profilo personalizzato",
    );
    assert.equal(
      (
        await connection.query(
          "SELECT * FROM forgia_global_profile_capability WHERE profile_id='teams' AND capability_id='people.invite'",
        )
      ).rowCount,
      1,
    );
    assert.equal(
      (
        await connection.query(
          "SELECT to_regclass('retirement_fixture.forgia_team') AS relation",
        )
      ).rows[0].relation,
      null,
    );
  } finally {
    await connection.query("ROLLBACK");
    connection.release();
  }
}
