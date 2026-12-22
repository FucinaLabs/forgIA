import { request } from "node:https";
import { z } from "zod";
import { protocolVersion, type NodeCommand } from "../shared/schemas/runner.ts";

export const endpoints = z.object({
  origins: z
    .array(
      z
        .url({ protocol: /^https$/ })
        .refine((value) => new URL(value).origin === value),
    )
    .min(1)
    .max(16),
  ca: z.string().min(64),
});
type Endpoint = z.infer<typeof endpoints>;
export type Credentials = { key: string; cert: string };
export class Refused extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Request refused");
    this.status = status;
  }
}
export type Send = (
  command: NodeCommand,
  signal: AbortSignal,
) => Promise<unknown>;

export function postNode(
  url: string,
  ca: string,
  identity: Credentials | undefined,
  command: unknown,
  signal: AbortSignal,
  timeout = 6000,
) {
  return new Promise<unknown>((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        agent: false,
        minVersion: "TLSv1.3",
        ca,
        ...identity,
        rejectUnauthorized: true,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        headers: { "content-type": "application/json" },
      },
      (res) => {
        let size = 0;
        const parts: Buffer[] = [];
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > 4 * 1024 * 1024)
            res.destroy(new Error("Oversized response"));
          else parts.push(chunk);
        });
        res.once("error", reject);
        res.once("end", () => {
          if (res.statusCode !== 200)
            return reject(new Refused(res.statusCode ?? 500));
          try {
            resolve(JSON.parse(Buffer.concat(parts).toString()));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(command));
  });
}

export function client(
  endpoint: Endpoint,
  credentials: () => Credentials | undefined,
) {
  let selected = 0;
  const origins = endpoints.parse(endpoint).origins;
  return async (command: NodeCommand, signal: AbortSignal) => {
    for (let i = 0; ; i++) {
      const index = selected;
      try {
        return await postNode(
          origins[index] + `/v${protocolVersion}/runner`,
          endpoint.ca,
          credentials(),
          command,
          signal,
          command.action === "pull" ? command.waitMs + 6000 : 6000,
        );
      } catch (error) {
        if (signal.aborted || (error instanceof Refused && error.status < 500))
          throw error;
        selected = (index + 1) % origins.length;
        if (i + 1 >= origins.length) throw error;
      }
    }
  };
}
