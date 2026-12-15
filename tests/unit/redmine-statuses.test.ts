import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { redmineProvider } from "../../server/domains/ticketing/providers/redmine";
const context = {
  url: "https://redmine.example.test/",
  key: "synthetic-key",
  externalProject: "fixture",
};
test("Redmine lists only statuses used by the person's tickets in the exact project", async () => {
  let mode = "normal";
  const probes: string[] = [];
  const fetch = mock.method(globalThis, "fetch", async (raw: string) => {
    const url = new URL(raw);
    if (url.pathname === "/users/current.json")
      return Response.json({ user: { id: 5 } });
    if (url.pathname === "/projects/fixture.json")
      return Response.json({ project: { id: 7, name: "Fixture" } });
    if (url.pathname === "/issue_statuses.json")
      return Response.json({
        issue_statuses: [
          { id: 1, name: "New" },
          { id: 2, name: "Later page status" },
          { id: 3, name: "Unused" },
        ],
      });
    assert.equal(url.pathname, "/issues.json");
    assert.equal(url.searchParams.get("project_id"), "7");
    assert.equal(url.searchParams.get("subproject_id"), "!*");
    assert.equal(url.searchParams.get("assigned_to_id"), "5");
    assert.equal(url.searchParams.get("limit"), "1");
    assert.equal(url.searchParams.get("offset"), "0");
    assert.equal(url.searchParams.has("subject"), false);
    const status = url.searchParams.get("status_id")!;
    probes.push(status);
    const present = mode !== "empty" && status !== "3";
    if (mode === "error") return Response.json({}, { status: 503 });
    return Response.json({
      total_count: present ? 30 : 0,
      issues: present
        ? [
            {
              project: { id: mode === "project" ? 99 : 7, name: "Fixture" },
              assigned_to: { id: mode === "person" ? 99 : 5, name: "Fixture" },
              status: {
                id: mode === "status" ? 99 : Number(status),
                name: "Fixture",
              },
            },
          ]
        : [],
    });
  });
  try {
    assert.deepEqual(await redmineProvider.statuses(context), [
      { id: "1", name: "New" },
      { id: "2", name: "Later page status" },
    ]);
    assert.deepEqual(probes, ["1", "2", "3"]);
    mode = "empty";
    assert.deepEqual(await redmineProvider.statuses(context), []);
    for (const current of ["project", "person", "status", "error"]) {
      mode = current;
      await assert.rejects(redmineProvider.statuses(context));
    }
  } finally {
    fetch.mock.restore();
  }
});
