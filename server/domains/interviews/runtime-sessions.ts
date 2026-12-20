import { readFile } from "node:fs/promises";
import type pg from "pg";
import { z } from "zod";
import { getConfig } from "../../lib/config";
import { recordDiagnostic } from "../audit/diagnostics";

async function sessionRequest(
  path: string,
  method: "GET" | "POST",
  payload?: unknown,
): Promise<Response | null> {
  const config = getConfig();
  if (!config.piCoordinatorUrl || !config.piTokenFile) return null;
  const token = (await readFile(config.piTokenFile, "utf8")).trim();
  return fetch(new URL(path, config.piCoordinatorUrl), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload ? { "content-type": "application/json" } : {}),
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(2000),
  });
}
export async function releaseRuntimeSession(id: string): Promise<boolean> {
  try {
    return (await sessionRequest(`/release/${id}`, "POST"))?.ok === true;
  } catch {
    return false;
  }
}
export async function drainSessionCleanup(
  database: pg.Pool,
  release = releaseRuntimeSession,
  budget = 100,
): Promise<number> {
  if (budget <= 0) return 0;
  const pending = await database.query<{ interview_id: string }>(
    "SELECT interview_id FROM forgia_interview_session_cleanup WHERE next_attempt_at<=now() ORDER BY next_attempt_at,created_at LIMIT $1",
    [Math.min(100, budget)],
  );
  let failures = 0;
  for (const row of pending.rows) {
    if (await release(row.interview_id)) {
      await database.query(
        "DELETE FROM forgia_interview_session_cleanup WHERE interview_id=$1",
        [row.interview_id],
      );
    } else {
      failures++;
      await database.query(
        "UPDATE forgia_interview_session_cleanup SET next_attempt_at=now()+interval '1 hour' WHERE interview_id=$1",
        [row.interview_id],
      );
    }
  }
  if (failures)
    recordDiagnostic({
      source: "server",
      kind: "handled",
      event: "runtime-session-cleanup-deferred",
      category: "unavailable",
      summary:
        "Rimozione delle sessioni Pi rinviata; le richieste restano nella coda durevole.",
      operation: { area: "runtime", name: "cleanup.sessions" },
      organizationId: null,
    });
  return pending.rows.length;
}

let cursor = "";
const inventorySchema = z.strictObject({
  ids: z.array(z.uuid()).max(100),
  next: z.union([z.literal(""), z.uuid()]),
});
export async function reconcileRuntimeSessions(
  databases: pg.Pool[] | ((ids: string[]) => Promise<pg.Pool[]>),
  rpc = sessionRequest,
) {
  const response = await rpc(`/sessions?after=${cursor}`, "GET");
  if (!response?.ok) throw new Error("runtime-session-inventory-unavailable");
  const inventory = inventorySchema.parse(await response.json());
  // Complete every organization lookup before deleting anything. A failed
  // lookup must never be interpreted as an absent interview.
  const known = new Map<string, { epoch: number; state: string }>();
  const targets =
    typeof databases === "function"
      ? await databases(inventory.ids)
      : databases;
  for (const database of targets) {
    const result = await database.query<{
      id: string;
      epoch: number;
      state: string;
    }>(
      "SELECT id,runtime_session_epoch AS epoch,state FROM forgia_interview WHERE id=ANY($1::uuid[])",
      [inventory.ids],
    );
    for (const row of result.rows) known.set(row.id, row);
  }
  for (const id of inventory.ids) {
    const row = known.get(id);
    if (!row) {
      if (!(await rpc(`/release/${id}`, "POST"))?.ok)
        throw new Error("runtime-session-release-unavailable");
    } else if (row.state !== "running" && row.state !== "publishing") {
      const pruned = await rpc(`/sessions/${id}/prune`, "POST", {
        epoch: row.epoch,
      });
      if (!pruned?.ok && pruned?.status !== 409)
        throw new Error("runtime-session-prune-unavailable");
    }
  }
  cursor = inventory.next;
}
