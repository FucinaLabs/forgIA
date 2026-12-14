import { resolve4 } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { interviewOutput, readJson, type InterviewInput } from "./contract.ts";
import { runtimeFailureSchema } from "../shared/schemas/ai-errors.ts";
import { RuntimeTurnError } from "./errors.ts";

const reserved = new Set<string>();
export async function cleanAbandoned() {}
export async function releaseSession(_key: string) {}
export async function runInterview(
  input: InterviewInput,
  signal: AbortSignal,
  progress: (stage: string) => void = () => {},
) {
  const token = (
    await readFile(
      process.env.FORGIA_PI_TOKEN_FILE || "/run/secrets/pi-runtime-token",
      "utf8",
    )
  ).trim();
  const addresses = await resolve4("ai-worker");
  const body = JSON.stringify(input);
  for (const address of addresses) {
    if (reserved.has(address)) continue;
    reserved.add(address);
    try {
      progress("starting");
      const response = await fetch(`http://${address}:4320/turn`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body,
        signal,
      });
      // A busy worker has not accepted this turn; no other response is retried.
      if (response.status === 429) {
        await response.body?.cancel();
        continue;
      }
      if (!response.ok) {
        const failure = runtimeFailureSchema.safeParse(
          response.body
            ? await readJson(response.body, 16 * 1024).catch(() => null)
            : null,
        );
        throw new RuntimeTurnError(
          failure.success ? failure.data : { error: "worker-failed" },
        );
      }
      if (!response.body) throw new Error("worker-output-missing");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.length;
          if (size > 256 * 1024) throw new Error("worker-output-limit");
          chunks.push(part.value);
        }
      } finally {
        await reader.cancel();
      }
      const result = interviewOutput.parse(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
      );
      progress("completed");
      return { executionId: randomUUID(), ...result };
    } finally {
      reserved.delete(address);
    }
  }
  throw new Error("runtime-busy");
}
