// Loaded only in the instrumented copy. No request data or environment values.
import {
  writeFileSync as writeSnapshot,
  renameSync as commitSnapshot,
} from "node:fs";
import { randomUUID as snapshotId } from "node:crypto";

const snapshotDir = process.env.FORGIA_COVERAGE_DIR;
const snapshotFile =
  (snapshotDir || "/tmp") + "/forgia-coverage-" + snapshotId() + ".json";
function flushCoverage() {
  if (!globalThis.__coverage__) return;
  const counters = {};
  for (const [file, { s, f, b }] of Object.entries(globalThis.__coverage__))
    counters[file] = { s, f, b };
  writeSnapshot(snapshotFile + ".tmp", JSON.stringify(counters), {
    mode: 0o600,
  });
  commitSnapshot(snapshotFile + ".tmp", snapshotFile);
}
process.on("exit", flushCoverage);
if (!snapshotDir) setInterval(flushCoverage, 1000).unref();
