import assert from "node:assert/strict";
import { test } from "node:test";
import { systemRoleCatalog } from "../../shared/access/system-roles.ts";
import {
  accessOverview,
  readGlobalAccess,
} from "../../server/domains/access/service.ts";

// Count database round trips, not elapsed milliseconds: independent of CI load.
function database(people) {
  const calls = [];
  let released = false;
  const client = {
    async query(sql, params) {
      calls.push(sql);
      if (!sql.includes('FROM "user"')) return { rows: [] };
      return {
        rows: params
          ? people.filter((person) => person.id === params[0])
          : people,
      };
    },
    release() {
      released = true;
    },
  };
  return {
    pool: { connect: async () => client },
    client,
    calls,
    released: () => released,
  };
}
const allowed = (effective) =>
  effective.filter((item) => item.allowed).map((item) => item.capabilityId);

test("Overview has constant database round trips as the user list grows", async () => {
  for (const size of [0, 1, 200]) {
    const people = Array.from({ length: size }, (_, index) => ({
      id: String(index),
      name: `Person ${index}`,
      isAdmin: false,
      hasClients: true,
      hasProjects: true,
      roleLabels: systemRoleCatalog.map((role) => role.id),
    }));
    const db = database(people);
    const overview = await accessOverview(db.pool);
    assert.equal(overview.people.length, size);
    assert.equal(
      db.calls.length,
      4,
      "BEGIN, snapshot isolation, one read, COMMIT",
    );
    assert.equal(db.released(), true);
    for (const person of overview.people) {
      assert.deepEqual(allowed(person.effective), [
        "clients.view",
        "projects.view",
        "integrations.view",
      ]);
      assert.deepEqual(
        person.roleLabels,
        systemRoleCatalog.map((role) => role.name),
      );
      assert.equal(
        "hasClients" in person,
        false,
        "Do not leak internal projection fields",
      );
    }
  }
});

test("Bulk and individual fixed-role decisions agree for every role-fact combination", async () => {
  for (const isAdmin of [false, true])
    for (const hasClients of [false, true])
      for (const hasProjects of [false, true]) {
        const person = { id: "fixture", isAdmin, hasClients, hasProjects };
        const db = database([person]);
        const single = await readGlobalAccess(person.id, db.client);
        assert.deepEqual(
          (await accessOverview(db.pool)).people[0].effective,
          single,
        );
        assert.equal(allowed(single).includes("clients.create"), isAdmin);
        assert.equal(
          allowed(single).includes("clients.view"),
          isAdmin || hasClients,
        );
        assert.equal(
          allowed(single).includes("integrations.view"),
          isAdmin || hasProjects,
        );
      }
  assert.deepEqual(await readGlobalAccess("missing", database([]).client), []);
});

test("Overview releases the connection and rolls back after a read failure", async () => {
  const db = database([]);
  const query = db.client.query;
  db.client.query = async (sql, params) => {
    if (sql.includes('FROM "user"')) throw new Error("fixture read failure");
    return query(sql, params);
  };
  await assert.rejects(accessOverview(db.pool), /fixture read failure/);
  assert.equal(db.calls.at(-1), "ROLLBACK");
  assert.equal(db.released(), true);
});
