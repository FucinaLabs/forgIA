export type DiagnosticSource = "server" | "interview";

export type DiagnosticKind =
  "expected" | "handled" | "unexpected" | "logging-failed";

type DiagnosticStackOrigin = "app" | "dependency";

export interface DiagnosticStackFrame {
  location: string;
  fn?: string;
  origin: DiagnosticStackOrigin;
}

export interface DiagnosticCause {
  name: string;
  message?: string;
  code?: string;
  statusCode?: number;
  syscall?: string;
  frames?: DiagnosticStackFrame[];
}

export interface DiagnosticOmittedField {
  field: string;
  reason: string;
}

export interface DiagnosticMissingContext {
  field: string;
  reason: string;
}

export interface DiagnosticOperation {
  area: string;
  name: string;
  step?: string;
  targetType?: string;
  targetId?: string;
  durationMs?: number;
  attempt?: number;
}

export interface DiagnosticRequest {
  method?: string;
  route?: string;
  path?: string;
  query?: Record<string, string | number | boolean>;
  requestId?: string;
  organizationId?: string | null;
  organizationScope?: "authenticated" | "installation" | "pre-auth" | "none";
  requestedOrganizationId?: string;
  actorType?: "user" | "impersonated" | "preview" | "anonymous" | "system";
  actorId?: string;
  contentType?: string;
  contentLength?: number;
}

export interface DiagnosticInput {
  fields: Record<string, string | number | boolean | null>;
  omitted?: DiagnosticOmittedField[];
}

export interface DiagnosticExternal {
  service?: string;
  provider?: string;
  operation?: string;
  status?: number;
  code?: string;
  endpoint?: string;
  host?: string;
  outcome?: string;
  rejected?: boolean;
  command?: string;
  responseCode?: number;
}

export interface DiagnosticDatabase {
  operation?: string;
  code?: string;
  severity?: string;
  table?: string;
  constraint?: string;
  schema?: string;
  column?: string;
  routine?: string;
}

export interface DiagnosticError {
  name: string;
  message?: string;
  code?: string;
  statusCode?: number;
  syscall?: string;
  stackStatus: "captured" | "app-frames-unavailable" | "no-stack";
  frames?: DiagnosticStackFrame[];
  causes?: DiagnosticCause[];
}

export interface DiagnosticRuntime {
  code?: string;
  provider?: string;
  model?: string;
  providerStatus?: number;
  stopReason?: string;
  endTurn?: boolean;
  assistantContentKinds?: string[];
  toolCalls?: string[];
  trace?: unknown[];
  exitCode?: number | null;
  signal?: string;
  outputExceeded?: boolean;
}

export interface DiagnosticLogging {
  droppedCount?: number;
  failedCount?: number;
  lastErrorCategory?: string;
}

export interface NormalizedDiagnostic {
  schemaVersion: number;
  kind: DiagnosticKind;
  summary: string;
  category: string;
  correlationId?: string;
  parentCorrelationId?: string;
  appVersion?: string;
  environment?: string;
  operation?: DiagnosticOperation;
  request?: DiagnosticRequest;
  input?: DiagnosticInput;
  external?: DiagnosticExternal;
  database?: DiagnosticDatabase;
  error?: DiagnosticError;
  runtime?: DiagnosticRuntime;
  logging?: DiagnosticLogging;
  missingContext?: DiagnosticMissingContext[];
}

export interface DiagnosticEntry {
  id: string;
  createdAt: string;
  source: DiagnosticSource;
  referenceId: string | null;
  event: string;
  details: Record<string, unknown>;
  normalized: NormalizedDiagnostic;
}

export interface DiagnosticLoggingStatus {
  droppedCount: number;
  failedCount: number;
  lastFailureAt: string | null;
  lastDroppedAt: string | null;
  lastErrorCategory: string | null;
}

export interface DiagnosticsPage {
  items: DiagnosticEntry[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  loggingStatus?: DiagnosticLoggingStatus;
}
