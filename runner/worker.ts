import { request } from "node:http";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  type Delivery,
  nodeCommand,
  leaseWindow,
  progressSchema,
  type NodeCommand,
} from "../shared/schemas/runner.ts";
import { load, save } from "./identity.ts";
import { Refused, type Send } from "./transport.ts";

type Event = z.infer<typeof progressSchema>;
type Completion = Extract<NodeCommand, { action: "complete" }>;
type Execute = (
  delivery: Delivery,
  signal: AbortSignal,
  event: (progress: Event) => Promise<void>,
) => Promise<unknown>;

// Only a locally configured Unix socket can reach the execution adapter.
// One NDJSON stream per operation. Closing it cancels that operation.
export function adapter(path: string): Execute {
  return async (delivery, signal, event) => {
    const response = await new Promise<import("node:http").IncomingMessage>(
      (resolve, reject) => {
        const call = request(
          {
            socketPath: path,
            path: "/v1/execute",
            method: "POST",
            signal,
            agent: false,
            headers: { "content-type": "application/json" },
          },
          resolve,
        );
        call.on("error", reject);
        call.end(JSON.stringify(delivery));
      },
    );
    if (response.statusCode !== 200) {
      response.destroy();
      throw Error("Execution refused");
    }
    let pending = "";
    let result: unknown;
    response.setEncoding("utf8");
    for await (const part of response) {
      pending += part;
      if (pending.length > 4 * 1024 * 1024) throw Error("Oversized response");
      let split: number;
      while ((split = pending.indexOf("\n")) >= 0) {
        const data = JSON.parse(pending.slice(0, split));
        pending = pending.slice(split + 1);
        if (result !== undefined) throw Error("Unexpected frame");
        if ("event" in data) await event(progressSchema.parse(data.event));
        else result = z.json().parse(data.value);
      }
    }
    if (pending || result === undefined) throw Error("Incomplete execution");
    return result;
  };
}

function lease(send: Send, exchangeId: string, parent: AbortSignal) {
  const stop = new AbortController();
  const signal = AbortSignal.any([parent, stop.signal]);
  let expires = 0,
    renew: NodeJS.Timeout | undefined,
    deadline: NodeJS.Timeout | undefined;
  function assertLive() {
    signal.throwIfAborted();
    if (expires && performance.now() >= expires) {
      stop.abort();
      signal.throwIfAborted();
    }
  }
  async function transmit(command: NodeCommand) {
    for (;;) {
      assertLive();
      const start = performance.now();
      try {
        const reply = await send(command, signal);
        assertLive();
        return { reply, start };
      } catch (error) {
        if (error instanceof Refused && error.status < 500) {
          stop.abort();
          throw error;
        }
        if (!expires) throw error;
        await delay(500, undefined, { signal });
      }
    }
  }
  async function extend(action: "accept" | "renew") {
    const { reply, start } = await transmit({ action, exchangeId });
    const window = leaseWindow
      .extend({ cursor: z.int().nonnegative() })
      .parse(reply);
    expires = start + window.remainingMs - window.marginMs;
    assertLive();
    clearTimeout(deadline);
    deadline = setTimeout(() => stop.abort(), expires - performance.now());
    renew = setTimeout(() => {
      void extend("renew").catch(() => stop.abort());
    }, window.renewMs);
    return window.cursor;
  }
  return {
    signal,
    transmit,
    assertLive,
    accept: () => extend("accept"),
    close() {
      clearTimeout(renew);
      clearTimeout(deadline);
      stop.abort();
    },
  };
}

export async function executeDelivery(
  dir: string,
  delivery: Delivery,
  send: Send,
  execute: Execute,
  parent: AbortSignal,
) {
  const { exchangeId } = delivery;
  const journal = join(dir, exchangeId + ".json");
  const grant = lease(send, exchangeId, parent);
  try {
    let position = await grant.accept();
    const previous = await load(journal);
    let receipt: Completion = {
      action: "complete",
      exchangeId,
      position,
      result: { ok: false },
    };
    if (previous) {
      const saved = nodeCommand.safeParse(previous);
      if (
        saved.success &&
        saved.data.action === "complete" &&
        saved.data.exchangeId === exchangeId
      )
        receipt = saved.data;
    } else {
      // A crash between this marker and the receipt leaves uncertain effects.
      // Fail the attempt without re-running those effects.
      await save(journal, { started: true });
      grant.assertLive();
      try {
        const value = await execute(delivery, grant.signal, async (event) => {
          await grant.transmit(
            nodeCommand.parse({
              action: "event",
              exchangeId,
              position: position + 1,
              event,
            }),
          );
          position++;
        });
        receipt.result = { ok: true, value: z.json().parse(value) };
      } catch {
        grant.assertLive();
      }
      receipt.position = position;
      await save(journal, receipt);
    }
    await grant.transmit(receipt);
    await rm(journal, { force: true });
  } finally {
    grant.close();
  }
}
