// Deterministic provider used only by the isolated runtime test image.
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type TranscriptContext,
  type Model,
  type Api,
} from "@earendil-works/pi-ai";

function createAssistantMessage(
  model: Model<Api>,
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    stopReason,
    timestamp: Date.now(),
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function assistantStream(
  model: Model<Api>,
  content: AssistantMessage["content"],
  stopReason: "stop" | "toolUse" | "length" | "deferred",
) {
  const stream = createAssistantMessageEventStream();
  const message = createAssistantMessage(model, content, stopReason);
  stream.push({ type: "start", partial: message });
  for (const [index, part] of content.entries()) {
    if (part.type === "text" && part.text) {
      stream.push({
        type: "text_start",
        contentIndex: index,
        partial: message,
      });
      stream.push({
        type: "text_delta",
        contentIndex: index,
        delta: part.text,
        partial: message,
      });
      stream.push({
        type: "text_end",
        contentIndex: index,
        content: part.text,
        partial: message,
      });
    }
  }
  stream.push({ type: "done", reason: stopReason, message });
  stream.end(message);
  return stream;
}

function foundFiles(results: TranscriptContext["messages"]): string[] {
  const listing = results.find(
    (message) => message.role === "toolResult" && message.toolName === "find",
  );
  if (!listing || listing.role !== "toolResult" || listing.isError) return [];
  const text = listing.content.find((item) => item.type === "text");
  if (!text || text.type !== "text") return [];
  return text.text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("No files"));
}

function ensureFindAndRead(
  model: Model<Api>,
  results: TranscriptContext["messages"],
) {
  const hasFind = results.some(
    (m) => m.role === "toolResult" && m.toolName === "find",
  );
  if (!hasFind)
    return assistantStream(
      model,
      [
        {
          type: "toolCall",
          id: "find-all",
          name: "find",
          arguments: { pattern: "*" },
        },
      ],
      "toolUse",
    );
  const unread = foundFiles(results).find(
    (path) =>
      !results.some(
        (r) => r.role === "toolResult" && r.toolCallId === `read-${path}`,
      ),
  );
  if (unread)
    return assistantStream(
      model,
      [
        {
          type: "toolCall",
          id: `read-${unread}`,
          name: "read",
          arguments: { path: unread },
        },
      ],
      "toolUse",
    );
  return null;
}

export function fixtureStream(model: Model<Api>, context: TranscriptContext) {
  const stream = createAssistantMessageEventStream();
  const serialized = JSON.stringify(context);
  if (!serialized.includes("Intervista individuale per un ticket"))
    throw new Error("fixture-skill-missing");
  if (serialized.includes("fixture-hang")) return stream;
  if (
    serialized.includes("fixture-provider-error") ||
    serialized.includes("fixture-provider-unknown")
  ) {
    const message = createAssistantMessage(model, [], "error");
    message.errorMessage = serialized.includes("fixture-provider-error")
      ? '429 {"error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. credential: pool-fixture-secret"},"request":{"prompt":"private payload"}}'
      : "Synthetic provider condition not mapped yet; token=pool-fixture-secret";
    stream.push({ type: "error", reason: "error", error: message });
    stream.end(message);
    return stream;
  }

  if (serialized.includes("Organization knowledge fixture marker"))
    return assistantStream(
      model,
      [{ type: "text", text: "Organization knowledge inherited." }],
      "stop",
    );

  const results = context.messages.filter((m) => m.role === "toolResult");
  const readStep = ensureFindAndRead(model, results);
  if (
    readStep &&
    !serialized.includes("Chiama ORA lo strumento propose_ticket")
  )
    return readStep;

  const forceProposal =
    serialized.includes('"generateProposalNow":true') ||
    serialized.includes("generare subito la proposta finale") ||
    serialized.includes("Chiama ORA lo strumento propose_ticket");
  const wantProposal =
    forceProposal || serialized.includes("fixture-answer-all-methods");

  if (wantProposal) {
    if (!results.some((r) => r.toolName === "propose_ticket")) {
      const readSnippets = results
        .filter((r) => r.toolName === "read")
        .map((r) => JSON.stringify(r.content))
        .join(" ");
      return assistantStream(
        model,
        [
          {
            type: "toolCall",
            id: "propose-1",
            name: "propose_ticket",
            arguments: {
              title: "Pagamento a rate",
              description:
                "Integrare le rate nel flusso esistente: " + readSnippets,
              criteria: [
                "Le rate sono disponibili per tutti i metodi di pagamento.",
              ],
            },
          },
        ],
        "toolUse",
      );
    }
    return assistantStream(
      model,
      [{ type: "text", text: "Proposta consegnata a ForgIA." }],
      "stop",
    );
  }

  if (serialized.includes("fixture-natural-question")) {
    return assistantStream(
      model,
      [{ type: "text", text: "Domanda naturale in Markdown senza tool?" }],
      "stop",
    );
  }

  return assistantStream(
    model,
    [
      {
        type: "text",
        text: "Le rate devono essere disponibili per tutti i metodi di pagamento?",
      },
    ],
    "stop",
  );
}
