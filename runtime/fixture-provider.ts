// Deterministic provider used only by the isolated runtime test image.
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type TranscriptContext,
  type Model,
  type Api,
} from "@earendil-works/pi-ai";

export function fixtureStream(model: Model<Api>, context: TranscriptContext) {
  const stream = createAssistantMessageEventStream();
  const serialized = JSON.stringify(context);
  if (!serialized.includes("Intervista individuale per un ticket"))
    throw new Error("fixture-skill-missing");
  if (serialized.includes("fixture-hang")) return stream;
  const results = context.messages.filter(
    (message) => message.role === "toolResult",
  );
  let content: AssistantMessage["content"];
  let stopReason: AssistantMessage["stopReason"] = "toolUse";
  const listing = results.find(
    (message) =>
      message.toolName === "repository_files" &&
      message.content.some(
        (item) => item.type === "text" && item.text.includes('"files":'),
      ),
  );
  if (!listing)
    content = [
      {
        type: "toolCall",
        id: "list",
        name: "repository_files",
        arguments: { operation: "list" },
      },
    ];
  else {
    const text = listing.content.find((item) => item.type === "text");
    const files = JSON.parse(text && text.type === "text" ? text.text : "{}")
      .files as { repositoryId: string; path: string }[];
    const next = files.find(
      (file) =>
        !results.some(
          (result) => result.toolCallId === `read-${file.repositoryId}`,
        ),
    );
    if (next)
      content = [
        {
          type: "toolCall",
          id: `read-${next.repositoryId}`,
          name: "repository_files",
          arguments: {
            operation: "read",
            repositoryId: next.repositoryId,
            path: next.path,
          },
        },
      ];
    else if (
      !results.some((message) => message.toolName === "interview_reply")
    ) {
      const resumed = serialized.includes("fixture-answer-all-methods");
      content = [
        {
          type: "toolCall",
          id: "reply",
          name: "interview_reply",
          arguments: resumed
            ? {
                kind: "proposal",
                title: "Pagamento a rate",
                description:
                  "Integrare le rate nel flusso esistente: " +
                  results
                    .filter(
                      (r) => r.toolName === "repository_files" && r !== listing,
                    )
                    .map((r) => JSON.stringify(r.content))
                    .join(" "),
                criteria: [
                  "Le rate sono disponibili per tutti i metodi di pagamento.",
                ],
              }
            : {
                kind: "question",
                question:
                  "Le rate devono essere disponibili per tutti i metodi di pagamento?",
              },
        },
      ];
    } else {
      content = [{ type: "text", text: "Proposta consegnata a ForgIA." }];
      stopReason = "stop";
    }
  }
  const message: AssistantMessage = {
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
  if (
    serialized.includes("fixture-provider-error") ||
    serialized.includes("fixture-provider-unknown")
  ) {
    message.stopReason = "error";
    message.content = [];
    message.errorMessage = serialized.includes("fixture-provider-error")
      ? '429 {"error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. credential: pool-fixture-secret"},"request":{"prompt":"private payload"}}'
      : "Synthetic provider condition not mapped yet; token=pool-fixture-secret";
    stream.push({ type: "error", reason: "error", error: message });
  } else {
    stream.push({ type: "done", reason: stopReason, message });
  }
  stream.end(message);
  return stream;
}
