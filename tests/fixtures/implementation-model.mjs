// Local OpenAI-compatible provider. The real worker must execute every tool,
// including the file writes, before the next request can advance the turn.
import { createServer } from "node:http";
function next(input, model, step) {
  const { role, context, repositories } = input;
  const call = (name, args) => ({ name, arguments: JSON.stringify(args) });
  if (role === "coder" && step < repositories.length) {
    const repo = repositories[step];
    const content = [
      repo.name,
      model,
      input.ticket.title,
      context.userFollowups.join(" "),
      input.projectKnowledge?.length ? "project" : "",
      input.organizationKnowledge?.length ? "organization" : "",
    ]
      .filter(Boolean)
      .join(" | ");
    // The first GitLab patch deliberately fails the real git diff --check.
    const dirty =
      input.branchName === "delivery/gitlab" &&
      context.userFollowups.length === 1;
    return call("write", {
      path: repo.directory + "/delivery.txt",
      content: content + (dirty ? "  \n" : "\n"),
    });
  }
  if (step > (role === "coder" ? repositories.length : 0)) return;
  if (role === "coder")
    return call("submit_implementation_report", {
      summary: "Delivery file written",
    });
  if (role === "planner")
    return call("submit_plan", {
      plan: "Write delivery.txt in each repository",
    });
  if (role === "reviewer")
    return call("submit_review", {
      summary: "Delivery approved",
      verdict: "approved",
      criteriaMet: true,
      findings: [],
    });
  const last = context.history.findLast((m) =>
    ["implementation", "followup"].includes(m.kind),
  );
  if (
    context.latestReview?.verdict === "approved" &&
    last?.kind === "implementation"
  )
    return call("supervisor_decision", {
      action: "complete",
      summary: "Delivery ready",
    });
  const targetRole = !context.latestPlan
    ? "planner"
    : last?.kind === "implementation"
      ? "reviewer"
      : "coder";
  return call("supervisor_decision", {
    action: "delegate",
    targetRole,
    task: "Process delivery file",
    rationale: "Next delivery step",
  });
}
createServer(async (req, res) => {
  if (
    req.url !== "/v1/chat/completions" ||
    req.headers.authorization !== "Bearer fixture-implementation"
  )
    return res.writeHead(403).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  const { messages, model } = JSON.parse(body);
  const start = messages.findLastIndex((m) => m.role === "user");
  const content = messages[start].content;
  const prompt =
    typeof content === "string"
      ? content
      : content.map((part) => part.text).join("");
  const input = JSON.parse(
    prompt.slice(prompt.indexOf('{"role":'), prompt.lastIndexOf("}") + 1),
  );
  const step = messages
    .slice(start + 1)
    .filter((m) => m.role === "tool").length;
  const tool = next(input, model, step);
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
        }) +
        "\n\n",
    );
  emit({
    role: "assistant",
    ...(tool
      ? {
          tool_calls: [
            { index: 0, id: "call_" + step, type: "function", function: tool },
          ],
        }
      : { content: "Done" }),
  });
  emit({}, tool ? "tool_calls" : "stop");
  res.end("data: [DONE]\n\n");
}).listen(8080);
