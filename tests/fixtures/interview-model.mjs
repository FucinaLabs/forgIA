// Only the OpenAI-compatible endpoint is synthetic. Ask Pi for README.md,
// then derive the answer from the tool result and the supplied user context.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

let release;
let interrupted = false;
function next(messages, model) {
  const users = messages.filter((m) => m.role === "user");
  const prompt = users
    .map((m) =>
      typeof m.content === "string" ? m.content : JSON.stringify(m.content),
    )
    .join("\n");
  const last = messages.at(-1);
  const call = (name, args) => ({ name, arguments: JSON.stringify(args) });
  const result = messages.find(
    (m) => m.role === "tool" && JSON.stringify(m).includes("Fixture only"),
  );
  if (last.role === "tool" && JSON.stringify(last).includes("reply-not-ready"))
    return "Lettura non registrata";
  if (!result && last.role === "user")
    return call("read", { path: "README.md" });
  if (!result) return "Repository non consultato";
  if (
    last.role === "tool" &&
    JSON.stringify(last).includes("Proposta acquisita")
  )
    return "Fatto";
  // History can include quoted file names or excerpts in earlier questions.
  const context = prompt.replace(
    /,"history":.*?,"repositories":/s,
    ',"repositories":',
  );
  const evidence = [
    "ORG_MARK",
    "PROJECT_MARK",
    "INACTIVE_MARK",
    "DISCARDED_MARK",
    "DOC_MARK",
    "TURN_MARK",
    "REMOVE_MARK",
    "image.png",
    "Jira fixture description",
    "Original fixture description",
  ].filter((marker) => context.includes(marker));
  if (
    users.length === 1 &&
    !prompt.includes('generateProposalNow":true') &&
    !prompt.includes("ANSWER_MARK") &&
    !prompt.includes("Allegati aggiuntivi")
  )
    return ["Verificato README", model, ...evidence].join(" ") + "?";
  function item(title) {
    return {
      title,
      description: "Versione " + model + " " + evidence.join(" "),
      criteria: ["Criterio iniziale"],
    };
  }
  return call("propose_ticket", {
    ...item(
      prompt.includes("REVIEW_MARK") ? "Nuova versione" : "Proposta iniziale",
    ),
    ...(prompt.includes("SPLIT_MARK") ||
    prompt.includes("Original fixture description")
      ? { additionalTickets: [item("Da rimuovere"), item("Attività figlia")] }
      : {}),
  });
}
createServer(async (req, res) => {
  if (req.url === "/continue" && release) {
    release();
    release = undefined;
    return res.writeHead(204).end();
  }
  if (req.headers.authorization !== "Bearer fixture-interview")
    return res.writeHead(403).end();
  if (req.url === "/v1/models")
    return res.end(
      JSON.stringify({
        data: [{ id: "fixture-main" }, { id: "fixture-other" }],
      }),
    );
  if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  const { messages, model } = JSON.parse(body);
  const reply = next(messages, model);
  const tool = typeof reply !== "string";
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const emit = (delta, finish_reason = null) =>
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-fixture",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta, finish_reason }],
          ...(finish_reason
            ? {
                usage: {
                  prompt_tokens: 120,
                  completion_tokens: 12,
                  total_tokens: 132,
                },
              }
            : {}),
        }) +
        "\n\n",
    );
  emit({ role: "assistant" });
  if (body.includes("DISCARDED_MARK") && !body.includes("ANSWER_MARK")) {
    emit({ content: "Tentativo interrotto" });
    return res.end(
      'data: {"error":{"message":"interrupted","code":"invalid_request_error"}}\n\n',
    );
  }
  if (tool)
    emit({
      tool_calls: [
        {
          index: 0,
          id: "call_" + randomUUID(),
          type: "function",
          function: reply,
        },
      ],
    });
  else {
    if (reply.startsWith("Verificato") && body.includes("STREAM_MARK")) {
      emit({ content: "Lettura in corso. " });
      await new Promise((resolve) => {
        const timeout = setTimeout(resolve, 45000);
        release = () => {
          clearTimeout(timeout);
          resolve();
        };
      });
    }
    if (
      reply.startsWith("Verificato") &&
      body.includes("INTERRUPT_MARK") &&
      !interrupted
    ) {
      interrupted = true;
      emit({ content: "Testo da scartare" });
      return res.end(
        'data: {"error":{"message":"interrupted","code":"invalid_request_error"}}\n\n',
      );
    }
    emit({ content: reply });
  }
  emit({}, tool ? "tool_calls" : "stop");
  res.end("data: [DONE]\n\n");
}).listen(8080);
