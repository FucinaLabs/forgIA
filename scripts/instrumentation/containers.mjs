import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

// Read only the test containers' own snapshots. Workers keep their original
// read-only mounts and export neither a new endpoint nor a host volume.
export async function collectContainers(compose, services, env = process.env) {
  const dir = env.FORGIA_COVERAGE_DIR;
  if (!dir) return;
  // Let resident processes finish a full one-second sampling interval.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const docker = (args) =>
    execFileSync("docker", args, {
      env,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
  const read = `
    const fs = require("node:fs");
    for (const name of fs.readdirSync("/tmp")) {
      if (/^forgia-coverage-[a-f0-9-]{36}\\.json$/.test(name)) {
        console.log(fs.readFileSync("/tmp/" + name, "utf8"));
      }
    }
  `;
  for (const service of services) {
    const ids = docker([...compose, "ps", "-q", service]).trim();
    if (!ids) throw new Error("No container for " + service);
    for (const id of ids.split("\n")) {
      const data = docker([
        "exec",
        "--user",
        "1000:1000",
        id,
        "node",
        "-e",
        read,
      ]).trim();
      if (!data) throw new Error("Missing coverage for " + service);
      writeFileSync(join(dir, service + "-" + randomUUID() + ".jsonl"), data);
    }
  }
}
