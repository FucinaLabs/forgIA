import { gatewayControl } from "../gateway/channel";
import { createServer } from "node:https";
import type { IncomingMessage } from "node:http";
import { TLSSocket } from "node:tls";
import { nodeCommand, protocolVersion } from "../../../shared/schemas/runner";
import { getSchedulerDatabase } from "../../lib/database";
import { ProtocolError, type Authority } from "./authority";
import { activate, enroll, identify, rotate, type Mode } from "./registry";
import { heartbeat, pull, respond } from "./exchange";

interface Options {
  ca: Authority;
  mode: Mode;
  host?: string;
  port: number;
}
type Waiter = { active: Set<string>; wake: () => void };

// A single short query per replica, including when another replica dispatched.
// A parked HTTP request holds only a timer and its own cancellation handler.
function notifications() {
  const waiting = new Map<string, Waiter>();
  let scanning = false;
  async function scan() {
    if (!waiting.size || scanning) return;
    scanning = true;
    try {
      const pending = await getSchedulerDatabase().query(
        "SELECT e.runner_id,e.id FROM public.forgia_runner_exchange e JOIN public.forgia_implementation_job j ON j.id=e.job_id AND j.attempts=e.attempt WHERE j.state='running' AND NOT j.cancel_requested AND j.lease_expires_at>now() AND e.finished_at IS NULL AND e.runner_id=ANY($1::uuid[])",
        [Array.from(waiting.keys())],
      );
      for (const row of pending.rows) {
        const entry = waiting.get(row.runner_id);
        if (entry && !entry.active.has(row.id)) entry.wake();
      }
    } finally {
      scanning = false;
    }
  }
  const timer = setInterval(() => {
    void scan().catch(() => undefined);
  }, 250);
  timer.unref();
  return {
    waiting: () => waiting.size,
    close() {
      clearInterval(timer);
      for (const entry of waiting.values()) entry.wake();
    },
    wait(req: IncomingMessage, id: string, ms: number, active: string[]) {
      if (waiting.has(id)) throw new ProtocolError(409);
      return new Promise<void>((resolve) => {
        function wake() {
          clearTimeout(timeout);
          waiting.delete(id);
          req.socket.off("close", wake);
          resolve();
        }
        const timeout = setTimeout(wake, ms);
        waiting.set(id, { wake, active: new Set(active) });
        req.socket.once("close", wake);
        if (req.socket.destroyed) wake();
      });
    },
  };
}

async function parse(request: IncomingMessage, gateway = false) {
  const parts: Buffer[] = [];
  let bytes = 0;
  const limit =
    request.socket instanceof TLSSocket && request.socket.authorized
      ? gateway
        ? 16384
        : 4 * 1024 * 1024
      : 2048;
  for await (const part of request) {
    bytes += part.length;
    if (bytes > limit) throw new ProtocolError(413);
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString()) as unknown;
  } catch {
    throw new ProtocolError(400);
  }
}

async function dispatch(
  request: IncomingMessage,
  { mode, ca }: Options,
  hub: ReturnType<typeof notifications>,
) {
  if (mode === "off" || request.method !== "POST") throw new ProtocolError();
  if (request.url === "/v1/gateway")
    return gatewayControl(request, ca, await parse(request, true));
  if (request.url !== `/v${protocolVersion}/runner`)
    throw new ProtocolError(426);
  const parsed = nodeCommand.safeParse(await parse(request));
  if (!parsed.success) throw new ProtocolError(400);
  const command = parsed.data;
  if (command.action === "enroll")
    return enroll(ca, command.token, command.publicKey, mode);
  const socket = request.socket;
  if (!(socket instanceof TLSSocket) || !socket.authorized)
    throw new ProtocolError();
  const { fingerprint256, valid_to } = socket.getPeerCertificate();
  if (command.action === "activate")
    return activate(fingerprint256, new Date(valid_to), mode);
  const peer = await identify(fingerprint256, mode);
  switch (command.action) {
    case "rotate":
      return rotate(ca, peer, command.publicKey);
    case "heartbeat":
      return heartbeat(peer, command);
    case "pull": {
      if (!command.free.implementation) {
        if (command.waitMs && command.free.interview)
          await hub.wait(request, peer.id, command.waitMs, command.active);
        return null;
      }
      const first = await pull(peer, command.active);
      if (first || !command.waitMs) return first;
      await hub.wait(request, peer.id, command.waitMs, command.active);
      if (socket.destroyed) return null;
      return pull(await identify(fingerprint256, mode), command.active);
    }
    default:
      return respond(peer, command);
  }
}

export async function listenRunner(options: Options) {
  const { key, cert, ca } = options.ca;
  const hub = notifications();
  // Enrollment alone uses server authentication. All other actions also
  // require an authorized TLS peer and a currently registered fingerprint.
  const server = createServer(
    {
      key,
      cert,
      ca,
      requestCert: true,
      rejectUnauthorized: false,
      minVersion: "TLSv1.3",
      requestTimeout: 12000,
      headersTimeout: 8000,
      handshakeTimeout: 8000,
    },
    (request, response) => {
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      void dispatch(request, options, hub)
        .then((result) => response.end(JSON.stringify(result)))
        .catch((error) => {
          response.statusCode =
            error instanceof ProtocolError ? error.status : 503;
          response.end("{}");
        });
    },
  );
  server.once("close", hub.close);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port, options.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    return Object.assign(server, { waiting: hub.waiting });
  } catch (error) {
    hub.close();
    throw error;
  }
}
