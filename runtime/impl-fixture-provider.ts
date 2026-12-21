// Deterministic provider used only by isolated implementation pool/integration tests.
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";

import { createFixtureAssistantMessage } from "./worker-helpers.ts";

function callTool(
  model: Model<Api>,
  name: string,
  args: Extract<
    AssistantMessage["content"][number],
    { type: "toolCall" }
  >["arguments"],
) {
  const stream = createAssistantMessageEventStream();
  const message = createFixtureAssistantMessage(
    model,
    [{ type: "toolCall", id: `call-${name}`, name, arguments: args }],
    "toolUse",
    { input: 100, output: 40 },
  );
  queueMicrotask(() => {
    stream.push({ type: "start", partial: message });
    stream.push({ type: "done", reason: "toolUse", message });
  });
  return stream;
}

function finishText(model: Model<Api>, text: string) {
  const stream = createAssistantMessageEventStream();
  const message = createFixtureAssistantMessage(
    model,
    [{ type: "text", text }],
    "stop",
    { input: 100, output: 40 },
  );
  queueMicrotask(() => {
    stream.push({ type: "start", partial: message });
    stream.push({
      type: "text_delta",
      contentIndex: 0,
      delta: text,
      partial: message,
    });
    stream.push({ type: "done", reason: "stop", message });
  });
  return stream;
}

export function implFixtureStream(
  model: Model<Api>,
  context: TranscriptContext,
  _options?: SimpleStreamOptions,
) {
  const last = context.messages[context.messages.length - 1];
  if (last?.role === "toolResult" && last.toolName === "ls")
    return callTool(model, "write", { path: "budget.txt", content: "fixture" });
  if (last?.role === "toolResult" && last.toolName === "write")
    return callTool(model, "submit_implementation_report", {
      summary: "fixture",
    });
  if (last?.role === "toolResult") {
    return finishText(model, "Step completato (fixture).");
  }
  const text =
    last && "content" in last
      ? typeof last.content === "string"
        ? last.content
        : last.content
            .map((part) => (part.type === "text" ? part.text : ""))
            .join(" ")
      : "";

  // Pi expands the skill command before the provider receives the prompt.
  const start = text.indexOf('{"role":');
  const prompt = start < 0 ? "" : text.slice(start);
  if (prompt.startsWith('{"role":"supervisor"')) {
    const hasPlan = prompt.includes('"latestPlan"');
    const hasReview = prompt.includes('"latestReview"');
    const approved = prompt.includes('"verdict":"approved"');
    if (!hasPlan) {
      return callTool(model, "supervisor_decision", {
        action: "delegate",
        targetRole: "planner",
        task: "Analizza il ticket e produci il piano tecnico.",
        rationale: "Serve un piano prima di modificare il codice.",
      });
    }
    if (!hasReview) {
      if (prompt.includes('"kind":"implementation"')) {
        return callTool(model, "supervisor_decision", {
          action: "delegate",
          targetRole: "reviewer",
          task: "Revisiona il diff e verifica i criteri del ticket.",
          rationale: "L'implementazione è pronta per la revisione.",
        });
      }
      return callTool(model, "supervisor_decision", {
        action: "delegate",
        targetRole: "coder",
        task: "Applica le modifiche previste dal piano.",
        rationale: "Piano approvato, si passa al codice.",
      });
    }
    if (approved) {
      return callTool(model, "supervisor_decision", {
        action: "complete",
        summary:
          "Implementazione fixture completata e revisionata con esito positivo.",
      });
    }
    return callTool(model, "supervisor_decision", {
      action: "delegate",
      targetRole: "coder",
      task: "Correggi i rilievi evidenziati dalla revisione.",
      rationale: "La revisione ha richiesto correzioni.",
    });
  }
  if (prompt.startsWith('{"role":"planner"')) {
    return callTool(model, "submit_plan", {
      plan: "1. Aggiornare il file di esempio.\n2. Eseguire i test di verifica.",
    });
  }
  if (text.includes("fixture-quota"))
    return callTool(model, "ls", { path: "." });
  if (text.includes('"task":"fixture-live-build"'))
    return callTool(model, "bash", {
      command: "printf ready > build-running && sleep 30",
    });
  if (prompt.startsWith('{"role":"coder"')) {
    return callTool(model, "submit_implementation_report", {
      summary: "Modifica applicata nel workspace fixture.",
      testsRun: "fixture-tests: passed",
    });
  }
  if (prompt.startsWith('{"role":"reviewer"')) {
    return callTool(model, "submit_review", {
      verdict: "approved",
      summary: "Diff coerente con il ticket fixture.",
      criteriaMet: true,
      testsSummary: "Tutti i controlli fixture verdi.",
      findings: [],
    });
  }
  return finishText(model, "Fixture pronto.");
}
