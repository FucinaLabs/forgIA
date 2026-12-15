import { randomUUID } from "node:crypto";
import { setHeader } from "h3";
import {
  diagnosticErrorDetails,
  diagnosticPath,
  extractSafeFrames,
} from "../domains/audit/request-diagnostics";
import { failureCategory } from "../domains/audit/failure";
import {
  isDiagnosticErrorRecorded,
  recordDiagnostic,
  runWithDiagnosticOperation,
  setDiagnosticOperation,
} from "../domains/audit/diagnostics";

const rejectionHookSymbol = Symbol.for("forgia.unhandledRejectionHook");

function installProcessDiagnostics() {
  const globalRegistry = globalThis as Record<symbol, boolean>;
  if (globalRegistry[rejectionHookSymbol]) return;
  globalRegistry[rejectionHookSymbol] = true;
  process.on("unhandledRejection", (reason) => {
    if (isDiagnosticErrorRecorded(reason)) return;
    const referenceId = randomUUID();
    void runWithDiagnosticOperation(
      { area: "process", name: "unhandledRejection" },
      async () => {
        recordDiagnostic({
          source: "server",
          kind: "unexpected",
          referenceId,
          event: "unhandled-rejection",
          error: reason,
          organizationId: null,
        });
      },
      {
        correlationId: referenceId,
        missingContextReason:
          "Promessa rifiutata non gestita fuori dal ciclo richiesta Nitro.",
      },
    );
  });
}

export default defineNitroPlugin((nitro) => {
  installProcessDiagnostics();

  nitro.hooks.hook("request", (event) => {
    const requestId = randomUUID();
    event.context.forgiaRequestId = requestId;
    setHeader(event, "X-ForgIA-Request-Id", requestId);
    setDiagnosticOperation(event, {
      area: event.path.startsWith("/api/") ? "api" : "page",
      name: event.path.startsWith("/api/") ? "api.request" : "ssr.render",
      step: "request.start",
    });
  });

  nitro.hooks.hook("error", (error, { event }) => {
    const status =
      error &&
      typeof error === "object" &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 500;
    if (status < 500) return;
    if (isDiagnosticErrorRecorded(error)) return;

    const requestId =
      typeof event?.context.forgiaRequestId === "string"
        ? event.context.forgiaRequestId
        : undefined;
    const route = event?.context.matchedRoute?.path;
    const safeRoute =
      route && /^\/[a-zA-Z0-9_/:*.\[\]-]{1,200}$/.test(route)
        ? route
        : undefined;
    const method = [
      "GET",
      "HEAD",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
    ].includes(event?.method || "")
      ? event?.method
      : undefined;
    const safePath = diagnosticPath(safeRoute, event?.path);
    const errorInfo = diagnosticErrorDetails(error);
    const appFrames = extractSafeFrames(
      error && typeof error === "object" && "stack" in error
        ? error.stack
        : undefined,
    )
      .frames.filter((frame) => frame.origin === "app")
      .map((frame) => frame.location);

    recordDiagnostic({
      source: "server",
      kind: "unexpected",
      ...(event?.context.organizationMember === true &&
      typeof event?.context.diagnosticOrganizationId === "string"
        ? { organizationId: event.context.diagnosticOrganizationId }
        : event
          ? {}
          : { organizationId: null }),
      referenceId: requestId,
      event: "server-error",
      error,
      details: {
        method,
        route: safeRoute,
        path: safePath,
        reason: failureCategory(error),
        status,
        errorType: errorInfo.name,
        frames: appFrames,
      },
    });
    console.error(
      JSON.stringify({
        event: "server-error",
        timestamp: new Date().toISOString(),
        requestId,
        method,
        route: safeRoute,
        path: safePath,
        reason: failureCategory(error),
        status,
        errorType: errorInfo.name,
        frames: appFrames,
      }),
    );
  });
});
