import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

// Run under Node permissions with just this entry point readable. Neither the
// Web checkout, database, network nor workspace volume is an input.
assert.throws(() => readFileSync("package.json"), {
  code: "ERR_ACCESS_DENIED",
});
assert.equal(process.permission.has("fs.write"), false);
assert.equal(process.env.DATABASE_URL, undefined);
const generations = new Set([null]);
const staged = new Set();
let runner, repository, owner;
const tree = "b".repeat(40);
function execute({ method, args }) {
  const [request, base] = args;
  if (request.assignment) {
    runner ??= request.assignment.runnerId;
    assert.equal(request.assignment.runnerId, runner);
    assert.equal(request.assignment.implementationId, owner);
    assert.equal(request.repositories[0].id, repository);
    assert.ok(generations.has(request.repositories[0].generation));
    for (const key of [
      "apiKey",
      "credential",
      "baseUrl",
      "sandboxId",
      "leaseToken",
      "path",
    ])
      assert.ok(!(key in request));
    assert.ok(!("path" in request.repositories[0]));
  } else {
    owner ??= request.implementationId;
    repository ??= request.repositoryId;
    assert.equal(request.implementationId, owner);
    assert.equal(request.repositoryId, repository);
    assert.ok(generations.has(request.generation));
  }
  const { stepId, assignment, role } = request;
  switch (method) {
    case "exists":
      return true;
    case "snapshot": {
      const diffText = request.generation ? "fixture patch" : "";
      const count = Number(!!diffText);
      return {
        diffText,
        headCommit: base,
        stats: {
          reviewTree: tree,
          diffDigest: createHash("sha256").update(diffText).digest("hex"),
          filesChanged: count,
          insertions: count,
          deletions: 0,
          truncated: false,
          files: [],
        },
      };
    }
    case "stage":
      assert.ok(!staged.size);
      staged.add(stepId);
      return;
    case "run": {
      assert.ok(staged.has(stepId));
      const skillVersion = "a".repeat(64);
      const decision = request.repositories[0].generation
        ? { action: "complete", summary: "ready" }
        : {
            action: "delegate",
            targetRole: "coder",
            task: "fixture",
            rationale: "test",
          };
      return {
        stepId,
        assignment,
        output:
          role === "coder"
            ? { role, summary: "applied", skillVersion }
            : { role, decision, skillVersion },
      };
    }
    case "collect":
      assert.equal(role, "coder");
      assert.ok(staged.has(stepId));
      generations.add(stepId);
      return;
    case "discard":
      assert.ok(staged.delete(stepId));
      return;
    case "check":
      assert.equal(args[2], tree);
      return { status: "passed", exitCode: 0 };
    case "verify":
      assert.equal(base.diffText, "fixture patch");
      assert.equal(base.stats.reviewTree, tree);
      return;
    case "commit":
      assert.equal(staged.size, 0);
      assert.equal(args[3].diffText, "fixture patch");
      return { commitSha: "c".repeat(40) };
    default:
      assert.fail(method);
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const value = execute(JSON.parse(line));
  process.stdout.write(JSON.stringify({ value }) + "\n");
}
