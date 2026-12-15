import { randomUUID } from "node:crypto";
import { setHeader } from "h3";
import {
  diagnosticException,
  diagnosticPath,
} from "../domains/audit/request-diagnostics";
import { failureCategory } from "../domains/audit/failure";
import { recordDiagnostic } from "../domains/audit/diagnostics";

// Stack frames are restricted to application paths and locations. Error messages,
// causes, request URLs and arguments can contain credentials or customer data.
function safeFrames(error: Error): string[] {
  if (typeof error.stack !== "string") return [];
  return error.stack
    .split("\n")
    .slice(1, 21)
    .flatMap((line) => {
      const match = line.match(
        /(?:^|[ (])(?:file:\/\/)?\/app\/((?:\.output\/server|server)\/[a-zA-Z0-9_./-]+\.(?:mjs|js|ts)):(\d{1,7}):(\d{1,7})(?:\)|$)/,
      );
      return match ? [`${match[1]}:${match[2]}:${match[3]}`] : [];
    });
}

export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook("request", (event) => {
    const requestId = randomUUID();
    event.context.forgiaRequestId = requestId;
    setHeader(event, "X-ForgIA-Request-Id", requestId);
  });

  nitro.hooks.hook("error", (error, { event }) => {
    const status =
      "statusCode" in error && typeof error.statusCode === "number"
        ? error.statusCode
        : 500;
    if (status < 500) return;
    const knownName = [
      "Error",
      "TypeError",
      "RangeError",
      "ReferenceError",
      "SyntaxError",
      "AbortError",
      "TimeoutError",
    ].includes(error.name)
      ? error.name
      : "Error";
    const route = event?.context.matchedRoute?.path;
    const safeRoute =
      route && /^\/api\/[a-zA-Z0-9_/:*.-]{1,200}$/.test(route)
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
    const details = {
      method,
      route: safeRoute,
      path: diagnosticPath(safeRoute, event?.path),
      payload: event?.context.forgiaDiagnosticPayload,
      reason: failureCategory(error),
      exceptions: diagnosticException(error),
      status,
      errorType: knownName,
      frames: safeFrames(error),
    };
    const requestId =
      typeof event?.context.forgiaRequestId === "string"
        ? event.context.forgiaRequestId
        : undefined;
    recordDiagnostic({
      source: "server",
      ...(typeof event?.context.diagnosticOrganizationId === "string"
        ? { organizationId: event.context.diagnosticOrganizationId }
        : {}),
      referenceId: requestId,
      event: "server-error",
      details,
    });
    console.error(
      JSON.stringify({
        event: "server-error",
        timestamp: new Date().toISOString(),
        requestId,
        ...details,
      }),
    );
  });
});
