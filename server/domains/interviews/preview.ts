import type { z } from "zod";
import { createError } from "h3";
import type { oauthCredentialSchema } from "../../../shared/schemas/ai";
import { readFile } from "node:fs/promises";
import { transaction } from "../../lib/database";
import { fail } from "../../lib/security";
import { getConfig } from "../../lib/config";
import {
  markDiagnosticErrorRecorded,
  recordDiagnostic,
} from "../audit/diagnostics";
import { recordRuntimeTurnMetric } from "../audit/metrics";
import {
  interviewErrorMessage,
  runtimeErrorResponseSchema,
  runtimeFailureCodeSchema,
} from "../../../shared/schemas/ai-errors";
import {
  readProject,
  assertProjectEditable,
  assertProjectRevision,
  projectAudit,
} from "../projects/policy";
import {
  interviewOutputSchema,
  type InterviewTurn,
} from "../../../shared/schemas/interviews";
import { repositoryRefs } from "./repositories";

// First technical integration: one bounded turn, no transcript or credential persistence.
export async function previewInterview(
  actor: string,
  projectId: string,
  input: InterviewTurn,
) {
  const config = getConfig();
  const context = await transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const project = await readProject(db, actor, projectId);
    assertProjectEditable(project);
    if (!config.piCoordinatorUrl || !config.piTokenFile)
      fail(503, "Il runtime Pi non è configurato.");
    const repositories = await repositoryRefs(db, projectId);
    if (!repositories.length)
      fail(422, "Collega un repository prima di avviare l’intervista.");
    if (repositories.length > 50)
      fail(413, "I repository superano il limite della prova di intervista.");
    if (repositories.some((row) => !row.commit))
      fail(
        409,
        "Sincronizza tutti i repository prima di provare l’intervista.",
      );
    return {
      revision: project.revision,
      repositories,
    };
  });
  const output = await executeInterview(input, context.repositories, {
    projectId,
  });
  await transaction(async (db) => {
    const project = await readProject(db, actor, projectId);
    assertProjectEditable(project);
    assertProjectRevision(project.revision, context.revision);
    if (
      !(
        await db.query(
          'SELECT 1 FROM public."user" WHERE id=$1 AND "isAdmin"',
          [actor],
        )
      ).rowCount
    )
      fail(403, "Operazione riservata agli amministratori di ForgIA.");
    await projectAudit(db, actor, "project.interview.preview", projectId);
  });
  return output;
}

export async function executeInterview(
  input: Omit<InterviewTurn, "apiKey"> & {
    supportsHierarchy?: boolean;
    apiKey: string;
    credential?: z.infer<typeof oauthCredentialSchema>;
    sessionKey?: string;
    sessionEpoch?: number;
    forceProposal?: boolean;
    jobId?: string;
    attachments?: {
      images: { name: string; mimeType: string; data: string }[];
      documents: {
        kind: "text" | "link";
        name: string;
        url?: string;
        content: string;
      }[];
    };
    projectKnowledge?: {
      title: string;
      category: string;
      content: string;
    }[];
    organizationKnowledge?: {
      title: string;
      category: string;
      content: string;
    }[];
  },
  repositories: {
    id: string;
    name: string;
    commit: string;
    path: string;
    rules: string[];
  }[],
  metricContext?: { organizationId?: string; projectId?: string },
) {
  const started = Date.now();
  const pathParts = repositories[0]?.path.split("/") ?? [];
  const metricOrgId =
    metricContext?.organizationId ??
    (/^[a-f0-9-]{36}$/i.test(pathParts[0] || "") ? pathParts[0] : undefined);
  const metricProjectId =
    metricContext?.projectId ??
    (/^[a-f0-9-]{36}$/i.test(pathParts[1] || "") ? pathParts[1] : undefined);
  const config = getConfig();
  if (!config.piCoordinatorUrl || !config.piTokenFile)
    fail(503, "Il runtime Pi non è configurato.");
  let output: ReturnType<typeof interviewOutputSchema.parse>;
  let runtimeDiagnostics:
    z.infer<typeof runtimeErrorResponseSchema> | undefined;
  let coordinatorStatus: number | undefined;
  try {
    const token = (await readFile(config.piTokenFile, "utf8")).trim();
    if (token.length < 32) throw new Error("runtime-token-invalid");
    const response = await fetch(
      new URL("/interview-turn", config.piCoordinatorUrl),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...input, repositories: repositories }),
        redirect: "error",
        signal: AbortSignal.timeout(config.piTimeoutMs + 10000),
      },
    );
    coordinatorStatus = response.status;
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (!response.body) throw new Error("runtime-response-empty");
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > (response.ok ? 256 * 1024 : 16 * 1024))
        throw new Error("runtime-response-limit");
      chunks.push(chunk);
    }
    const payload: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!response.ok) {
      const failure = runtimeErrorResponseSchema.safeParse(payload);
      if (failure.success) runtimeDiagnostics = failure.data;
      throw new Error(
        failure.success
          ? (failure.data.code ?? failure.data.error)
          : response.status === 504
            ? "runtime-timeout"
            : response.status === 429
              ? "runtime-busy"
              : "runtime-failed",
      );
    }
    output = interviewOutputSchema.parse(payload);
    if (
      output.consulted.some(
        (repo) =>
          !repositories.some(
            (allowed) =>
              allowed.id === repo.repositoryId &&
              allowed.commit === repo.commit,
          ),
      )
    )
      throw new Error("runtime-source-invalid");
  } catch (error) {
    if (error && typeof error === "object" && "statusCode" in error)
      throw error;
    const timedOut =
      error instanceof Error &&
      ["TimeoutError", "AbortError"].includes(error.name);
    const known = runtimeFailureCodeSchema.safeParse(
      error instanceof Error ? error.message : undefined,
    );
    const code = timedOut
      ? "runtime-timeout"
      : known.success
        ? known.data
        : "runtime-failed";
    console.warn(
      JSON.stringify({
        event: "interview-runtime-failed",
        code,
        jobId: input.jobId,
        provider: input.provider,
      }),
    );
    const safeModel =
      typeof input.model === "string" ? input.model.slice(0, 120) : undefined;
    recordDiagnostic({
      source: "interview",
      kind: "handled",
      referenceId: input.jobId,
      correlationId: input.jobId,
      event: "interview-runtime-failed",
      category: code,
      summary: `Turno intervista AI (${input.provider}${safeModel ? ` · ${safeModel}` : ""}) fallito: ${code}${runtimeDiagnostics?.providerStatus ? ` (provider HTTP ${runtimeDiagnostics.providerStatus})` : ""}`,
      operation: {
        area: "interview",
        name: "interview.turn",
        step: "pi-coordinator",
        targetType: input.sessionKey ? "interview" : undefined,
        targetId: input.sessionKey,
        durationMs: Date.now() - started,
      },
      external: {
        service: "pi-coordinator",
        provider: input.provider,
        endpoint: "/interview-turn",
        ...(runtimeDiagnostics?.providerStatus || coordinatorStatus
          ? { status: runtimeDiagnostics?.providerStatus ?? coordinatorStatus }
          : {}),
        code,
      },
      runtime: {
        code,
        provider: input.provider,
        ...(safeModel ? { model: safeModel } : {}),
        ...(runtimeDiagnostics?.providerStatus
          ? { providerStatus: runtimeDiagnostics.providerStatus }
          : {}),
        ...(runtimeDiagnostics?.diagnostics ?? {}),
      },
      input: {
        fields: {
          provider: input.provider,
          ...(safeModel ? { model: safeModel } : {}),
          mode: input.mode,
          ...(input.sessionKey ? { interviewId: input.sessionKey } : {}),
        },
        omitted: [
          {
            field: "topic/history/attachments",
            reason: "conversation-and-repo-content-omitted",
          },
          { field: "apiKey/credential", reason: "sensitive-credential" },
          {
            field: "providerDetail",
            reason: "kept-in-coordinator-operator-log",
          },
        ],
      },
      extraSecrets: [
        input.apiKey,
        input.credential?.access || "",
        input.credential?.refresh || "",
      ],
      error,
      details: {
        code,
        provider: input.provider,
        ...(runtimeDiagnostics?.providerStatus
          ? { providerStatus: runtimeDiagnostics.providerStatus }
          : {}),
        ...(runtimeDiagnostics?.diagnostics
          ? { diagnostics: runtimeDiagnostics.diagnostics }
          : {}),
      },
    });
    await recordRuntimeTurnMetric({
      organizationId: metricOrgId,
      projectId: metricProjectId,
      provider: input.provider,
      model: typeof input.model === "string" ? input.model : undefined,
      outcome:
        code === "runtime-busy"
          ? "busy"
          : code === "runtime-timeout"
            ? "timeout"
            : "failed",
      errorCode: code,
      durationMs: Date.now() - started,
    });
    const clientError = createError({
      statusCode:
        code === "runtime-timeout" ? 504 : code === "runtime-busy" ? 429 : 502,
      message: interviewErrorMessage(code),
      data: {
        referenceId: input.jobId,
        ...(code === "runtime-busy" ? { code } : {}),
      },
    });
    markDiagnosticErrorRecorded(clientError);
    throw clientError;
  }
  await recordRuntimeTurnMetric({
    organizationId: metricOrgId,
    projectId: metricProjectId,
    provider: input.provider,
    model: typeof input.model === "string" ? input.model : undefined,
    outcome: "succeeded",
    durationMs: Date.now() - started,
    inputTokens: output.usage?.input,
    outputTokens: output.usage?.output,
    cacheReadTokens: output.usage?.cacheRead,
    cacheWriteTokens: output.usage?.cacheWrite,
  });
  return output;
}

export async function runtimeProgress(id: string): Promise<{
  progress: string;
  queuePosition?: number;
  queueLength?: number;
}> {
  const config = getConfig();
  if (!config.piCoordinatorUrl || !config.piTokenFile)
    return { progress: "preparing" };
  try {
    const token = (await readFile(config.piTokenFile, "utf8")).trim();
    const response = await fetch(
      new URL(`/progress/${id}`, config.piCoordinatorUrl),
      {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      },
    );
    if (!response.ok) return { progress: "preparing" };
    const value = (await response.json()) as {
      stage?: string;
      queuePosition?: unknown;
      queueLength?: unknown;
    };
    const progress = [
      "queued",
      "creating",
      "reusing",
      "starting",
      "thinking",
      "completed",
    ].includes(value.stage || "")
      ? value.stage!
      : "preparing";
    if (
      progress === "queued" &&
      typeof value.queuePosition === "number" &&
      Number.isInteger(value.queuePosition) &&
      value.queuePosition >= 1 &&
      value.queuePosition <= 100
    ) {
      return {
        progress,
        queuePosition: value.queuePosition,
        ...(typeof value.queueLength === "number" &&
        Number.isInteger(value.queueLength) &&
        value.queueLength >= value.queuePosition &&
        value.queueLength <= 100
          ? { queueLength: value.queueLength }
          : {}),
      };
    }
    return { progress };
  } catch {
    return { progress: "preparing" };
  }
}

export { releaseRuntimeSession } from "./runtime-sessions";

export async function openRuntimeStream(
  jobId: string,
  signal: AbortSignal,
): Promise<Response | null> {
  const config = getConfig();
  if (!config.piCoordinatorUrl || !config.piTokenFile) return null;
  try {
    const token = (await readFile(config.piTokenFile, "utf8")).trim();
    const timeoutSignal = AbortSignal.timeout(config.piTimeoutMs + 30000);
    const combinedSignal = AbortSignal.any([signal, timeoutSignal]);
    const response = await fetch(
      new URL(`/stream/${jobId}`, config.piCoordinatorUrl),
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "text/event-stream",
        },
        redirect: "error",
        signal: combinedSignal,
      },
    );
    return response.ok && response.body ? response : null;
  } catch {
    return null;
  }
}
