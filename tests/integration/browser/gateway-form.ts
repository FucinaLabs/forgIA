import * as demo from "../../../gateway/browser";
import type { Intent, Trust } from "../../../shared/schemas/gateway";
export async function exchange(
  request: Intent,
  directory: Trust,
  endpoint: string,
) {
  const field = document.querySelector<HTMLInputElement>("#test-credential")!;
  async function send(data: unknown) {
    const result = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
      cache: "no-store",
    });
    if (!result.headers.get("cache-control")?.includes("no-store"))
      throw Error("cache policy");
    return { code: result.status, body: await result.json() };
  }
  try {
    const offer = await send({ action: "prepare", intent: request });
    const envelope = await demo.sealCredential(
      directory,
      request,
      offer.body.response,
      request.operation === "put" ? field.value : null,
    );
    field.value = "";
    const command = { action: "submit", intent: request, envelope };
    const reply = await send(command).catch((e: unknown) => {
      if (e instanceof TypeError)
        return { code: 0, body: { response: undefined } };
      throw e;
    });
    return {
      code: reply.code,
      command,
      response: reply.body.response,
      ack:
        reply.code === 200
          ? await demo.verifyReceipt(directory, request, reply.body.response)
          : null,
    };
  } finally {
    field.value = "";
  }
}
