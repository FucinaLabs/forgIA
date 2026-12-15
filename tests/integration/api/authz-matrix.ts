import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext } from "@playwright/test";

interface RuntimeMatrixRow {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  data?: unknown;
  expected: Partial<Record<"anonymous" | "stale" | "member" | "admin", number>>;
}

const matrixPath = join(
  fileURLToPath(new URL("../../../", import.meta.url)),
  "tests/fixtures/authz-runtime-matrix.json",
);

export async function verifyAuthzRuntimeMatrix(actors: {
  anonymous: APIRequestContext;
  stale: APIRequestContext;
  member: APIRequestContext;
  admin: APIRequestContext;
}) {
  const rows: RuntimeMatrixRow[] = JSON.parse(
    await readFile(matrixPath, "utf8"),
  );
  for (const row of rows) {
    for (const actorName of [
      "anonymous",
      "stale",
      "member",
      "admin",
    ] as const) {
      const expectedStatus = row.expected[actorName];
      if (expectedStatus === undefined) continue;
      const client = actors[actorName];
      const options = row.data !== undefined ? { data: row.data } : undefined;
      const response =
        row.method === "GET"
          ? await client.get(row.path)
          : row.method === "POST"
            ? await client.post(row.path, options)
            : row.method === "PATCH"
              ? await client.patch(row.path, options)
              : row.method === "PUT"
                ? await client.put(row.path, options)
                : await client.delete(row.path, options);
      assert.equal(
        response.status(),
        expectedStatus,
        `Authz runtime matrix mismatch for ${actorName} ${row.method} ${row.path}`,
      );
    }
  }
}
