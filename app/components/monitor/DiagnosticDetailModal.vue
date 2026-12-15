<script setup lang="ts">
import type {
  DiagnosticEntry,
  DiagnosticKind,
} from "#shared/types/diagnostics";

const props = defineProps<{
  entry: DiagnosticEntry | null;
}>();
const emit = defineEmits<{
  close: [];
  correlate: [id: string];
}>();

const { tx, formatDate } = useAppLocale();
const copied = ref<"json" | "issue" | null>(null);

watch(
  () => props.entry?.id,
  () => {
    copied.value = null;
  },
);

const normalized = computed(() => props.entry?.normalized);

function kindMeta(kind: DiagnosticKind) {
  switch (kind) {
    case "unexpected":
      return {
        label: tx("Eccezione imprevista"),
        status: "error" as const,
        icon: "i-lucide-octagon-alert",
      };
    case "handled":
      return {
        label: tx("Errore gestito"),
        status: "warning" as const,
        icon: "i-lucide-triangle-alert",
      };
    case "expected":
      return {
        label: tx("Errore previsto"),
        status: "info" as const,
        icon: "i-lucide-info",
      };
    case "logging-failed":
      return {
        label: tx("Registrazione fallita"),
        status: "neutral" as const,
        icon: "i-lucide-circle-alert",
      };
  }
}

const appFrames = computed(() =>
  (normalized.value?.error?.frames || []).filter(
    (frame) => frame.origin === "app",
  ),
);

const dependencyFrames = computed(() =>
  (normalized.value?.error?.frames || []).filter(
    (frame) => frame.origin === "dependency",
  ),
);

const safeInputEntries = computed(() =>
  Object.entries(normalized.value?.input?.fields || {}),
);

const queryEntries = computed(() =>
  Object.entries(normalized.value?.request?.query || {}),
);

const organizationLabel = computed(() => {
  const req = normalized.value?.request;
  if (!req) return tx("Non disponibile");
  if (req.organizationId) return req.organizationId;
  if (req.organizationScope === "pre-auth")
    return tx("Pre-autenticazione (non attribuita)");
  if (req.organizationScope === "installation") return tx("Installazione");
  return tx("Nessuna");
});

const rawSanitizedJson = computed(() =>
  props.entry ? JSON.stringify(props.entry.details, null, 2) : "",
);

async function copySummary() {
  if (!props.entry) return;
  try {
    await navigator.clipboard.writeText(
      JSON.stringify(
        {
          id: props.entry.id,
          createdAt: props.entry.createdAt,
          source: props.entry.source,
          referenceId: props.entry.referenceId,
          event: props.entry.event,
          details: props.entry.details,
        },
        null,
        2,
      ),
    );
    copied.value = "json";
  } catch {
    copied.value = null;
  }
}

async function copyIssueReport() {
  if (!props.entry || !normalized.value) return;
  const n = normalized.value;
  const lines = [
    `### ${n.summary}`,
    `- **Event:** \`${props.entry.event}\` (\`${n.kind}\` / \`${n.category}\`)`,
    `- **Version:** \`v${n.appVersion || "?"}\` (${n.environment || "unknown"})`,
    `- **Timestamp (UTC):** ${props.entry.createdAt}`,
    `- **Reference ID:** \`${props.entry.referenceId || n.correlationId || "none"}\``,
    ...(n.request
      ? [
          `- **Request:** \`${n.request.method || "—"} ${n.request.path || n.request.route || "—"}\``,
        ]
      : []),
    ...(appFrames.value.length
      ? [
          "",
          "**App stack frames:**",
          "```",
          ...appFrames.value.map(
            (f) => `${f.fn ? `${f.fn} ` : ""}${f.location}`,
          ),
          "```",
        ]
      : []),
    "",
    "<details><summary>Sanitized diagnostic JSON</summary>",
    "",
    "```json",
    rawSanitizedJson.value,
    "```",
    "</details>",
  ];
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    copied.value = "issue";
  } catch {
    copied.value = null;
  }
}

function correlateBy(id: string) {
  emit("correlate", id);
  emit("close");
}
</script>

<template>
  <AppModal
    :open="!!entry"
    size="xl"
    :title="normalized?.summary || entry?.event || tx('Dettaglio log tecnico')"
    :description="
      entry ? `${formatDate(entry.createdAt)} · ${entry.event}` : undefined
    "
    @update:open="!$event && emit('close')"
  >
    <template v-if="entry && normalized" #body>
      <div class="min-w-0 ds-stack-section">
        <div
          class="flex flex-wrap items-center justify-between ds-gap-related ds-bg-elevated ds-outline ds-border ds-radius-container ds-p-compact"
        >
          <div class="flex flex-wrap items-center ds-gap-related">
            <AppStatusBadge
              :status="kindMeta(normalized.kind).status"
              :icon="kindMeta(normalized.kind).icon"
            >
              {{ kindMeta(normalized.kind).label }}
            </AppStatusBadge>
            <UBadge color="neutral" variant="soft">
              {{ normalized.category }}
            </UBadge>
            <UBadge color="neutral" variant="outline">
              {{
                entry.source === "interview"
                  ? tx("Intervista AI")
                  : tx("Server")
              }}
            </UBadge>
            <span
              v-if="normalized.appVersion || normalized.environment"
              class="ds-type-metadata ds-text-muted ds-font-mono"
            >
              {{
                [
                  normalized.appVersion ? `v${normalized.appVersion}` : null,
                  normalized.environment,
                ]
                  .filter(Boolean)
                  .join(" · ")
              }}
            </span>
          </div>
          <div class="flex flex-wrap items-center ds-gap-related">
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-lucide-bug"
              @click="copyIssueReport"
            >
              {{
                copied === "issue"
                  ? tx("Report copiato")
                  : tx("Copia report issue")
              }}
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-lucide-copy"
              @click="copySummary"
            >
              {{
                copied === "json" ? tx("Dettagli copiati") : tx("Copia JSON")
              }}
            </UButton>
          </div>
        </div>

        <div class="ds-stack-compact">
          <h3 class="ds-type-section ds-font-semibold">
            {{ tx("Correlazione e operazione") }}
          </h3>
          <dl class="grid ds-grid-description ds-gap-related ds-type-body">
            <dt class="ds-text-muted">{{ tx("Riferimento") }}</dt>
            <dd class="flex flex-wrap items-center ds-gap-related min-w-0">
              <span class="ds-font-mono break-all">{{
                entry.referenceId || tx("Non disponibile")
              }}</span>
              <AppInlineLink
                v-if="entry.referenceId"
                tone="link"
                @click="correlateBy(entry.referenceId)"
              >
                {{ tx("Filtra correlati") }}
              </AppInlineLink>
            </dd>
            <template
              v-if="
                normalized.correlationId &&
                normalized.correlationId !== entry.referenceId
              "
            >
              <dt class="ds-text-muted">{{ tx("ID correlazione") }}</dt>
              <dd class="flex flex-wrap items-center ds-gap-related min-w-0">
                <span class="ds-font-mono break-all">{{
                  normalized.correlationId
                }}</span>
                <AppInlineLink
                  tone="link"
                  @click="correlateBy(normalized.correlationId!)"
                >
                  {{ tx("Filtra correlati") }}
                </AppInlineLink>
              </dd>
            </template>
            <template v-if="normalized.parentCorrelationId">
              <dt class="ds-text-muted">{{ tx("Richiesta origine") }}</dt>
              <dd class="flex flex-wrap items-center ds-gap-related min-w-0">
                <span class="ds-font-mono break-all">{{
                  normalized.parentCorrelationId
                }}</span>
                <AppInlineLink
                  tone="link"
                  @click="correlateBy(normalized.parentCorrelationId!)"
                >
                  {{ tx("Filtra correlati") }}
                </AppInlineLink>
              </dd>
            </template>
            <template v-if="normalized.operation">
              <dt class="ds-text-muted">{{ tx("Area e operazione") }}</dt>
              <dd class="ds-font-mono break-words">
                {{ normalized.operation.area }} ·
                {{ normalized.operation.name }}
                <template v-if="normalized.operation.step">
                  ({{ normalized.operation.step }})
                </template>
              </dd>
              <template v-if="normalized.operation.targetId">
                <dt class="ds-text-muted">{{ tx("Risorsa") }}</dt>
                <dd class="ds-font-mono break-all">
                  {{
                    normalized.operation.targetType
                      ? `${normalized.operation.targetType}: `
                      : ""
                  }}{{ normalized.operation.targetId }}
                </dd>
              </template>
              <template v-if="normalized.operation.durationMs !== undefined">
                <dt class="ds-text-muted">{{ tx("Durata") }}</dt>
                <dd class="ds-font-mono">
                  {{ normalized.operation.durationMs }} ms
                </dd>
              </template>
              <template v-if="normalized.operation.attempt !== undefined">
                <dt class="ds-text-muted">{{ tx("Tentativo") }}</dt>
                <dd class="ds-font-mono">{{ normalized.operation.attempt }}</dd>
              </template>
            </template>
          </dl>
        </div>

        <div class="ds-stack-compact">
          <h3 class="ds-type-section ds-font-semibold">
            {{ tx("Richiesta HTTP") }}
          </h3>
          <dl
            v-if="normalized.request"
            class="grid ds-grid-description ds-gap-related ds-type-body"
          >
            <dt class="ds-text-muted">{{ tx("Metodo e percorso") }}</dt>
            <dd class="ds-font-mono break-all">
              {{ normalized.request.method || "—" }}
              {{ normalized.request.path || tx("Non disponibile") }}
            </dd>
            <dt class="ds-text-muted">{{ tx("Route applicativa") }}</dt>
            <dd class="ds-font-mono break-all">
              {{ normalized.request.route || tx("Non abbinata") }}
            </dd>
            <dt class="ds-text-muted">{{ tx("Request ID") }}</dt>
            <dd class="ds-font-mono break-all">
              {{ normalized.request.requestId || tx("Non disponibile") }}
            </dd>
            <dt class="ds-text-muted">{{ tx("Organizzazione") }}</dt>
            <dd class="ds-font-mono break-all">{{ organizationLabel }}</dd>
            <template v-if="normalized.request.requestedOrganizationId">
              <dt class="ds-text-muted">
                {{ tx("Organizzazione richiesta") }}
              </dt>
              <dd class="ds-font-mono break-all">
                {{ normalized.request.requestedOrganizationId }}
              </dd>
            </template>
            <dt class="ds-text-muted">{{ tx("Attore") }}</dt>
            <dd class="ds-font-mono break-all">
              {{ normalized.request.actorType || "anonymous" }}
              <template v-if="normalized.request.actorId">
                · {{ normalized.request.actorId }}
              </template>
            </dd>
            <template v-if="queryEntries.length">
              <dt class="ds-text-muted">{{ tx("Parametri sicuri") }}</dt>
              <dd class="ds-font-mono break-words">
                {{
                  queryEntries.map(([k, v]) => `${k}=${String(v)}`).join(" · ")
                }}
              </dd>
            </template>
          </dl>
          <p v-else class="ds-type-body ds-text-muted">
            {{ tx("Nessuna richiesta HTTP attiva per questo evento.") }}
          </p>
        </div>

        <div
          v-if="
            normalized.external ||
            normalized.database ||
            normalized.runtime ||
            normalized.logging
          "
          class="ds-stack-compact"
        >
          <h3 class="ds-type-section ds-font-semibold">
            {{ tx("Database, servizi esterni e runtime") }}
          </h3>
          <dl class="grid ds-grid-description ds-gap-related ds-type-body">
            <template v-if="normalized.external">
              <dt class="ds-text-muted">{{ tx("Servizio / Provider") }}</dt>
              <dd class="ds-font-mono break-words">
                {{
                  [normalized.external.provider, normalized.external.service]
                    .filter(Boolean)
                    .join(" · ")
                }}
                <template v-if="normalized.external.host">
                  ({{ normalized.external.host }})
                </template>
              </dd>
              <template v-if="normalized.external.endpoint">
                <dt class="ds-text-muted">{{ tx("Endpoint") }}</dt>
                <dd class="ds-font-mono break-all">
                  {{ normalized.external.endpoint }}
                </dd>
              </template>
              <template
                v-if="
                  normalized.external.status || normalized.external.responseCode
                "
              >
                <dt class="ds-text-muted">{{ tx("Stato risposta") }}</dt>
                <dd class="ds-font-mono">
                  {{
                    normalized.external.status ||
                    normalized.external.responseCode
                  }}
                </dd>
              </template>
              <template
                v-if="
                  normalized.external.outcome ||
                  normalized.external.code ||
                  normalized.external.command
                "
              >
                <dt class="ds-text-muted">{{ tx("Esito / Codice") }}</dt>
                <dd class="ds-font-mono break-words">
                  {{
                    [
                      normalized.external.outcome,
                      normalized.external.code,
                      normalized.external.command,
                      normalized.external.rejected !== undefined
                        ? normalized.external.rejected
                          ? "rejected"
                          : "uncertain"
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  }}
                </dd>
              </template>
            </template>
            <template v-if="normalized.database">
              <dt class="ds-text-muted">{{ tx("Errore database") }}</dt>
              <dd class="ds-font-mono break-words">
                {{
                  [
                    normalized.database.code,
                    normalized.database.severity,
                    normalized.database.routine,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                }}
              </dd>
              <template
                v-if="
                  normalized.database.table || normalized.database.constraint
                "
              >
                <dt class="ds-text-muted">{{ tx("Tabella / Vincolo") }}</dt>
                <dd class="ds-font-mono break-words">
                  {{
                    [
                      normalized.database.schema,
                      normalized.database.table,
                      normalized.database.column,
                      normalized.database.constraint,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  }}
                </dd>
              </template>
            </template>
            <template v-if="normalized.runtime">
              <dt class="ds-text-muted">{{ tx("Runtime AI") }}</dt>
              <dd class="ds-font-mono break-words">
                {{
                  [
                    normalized.runtime.code,
                    normalized.runtime.provider,
                    normalized.runtime.model,
                    normalized.runtime.providerStatus
                      ? `HTTP ${normalized.runtime.providerStatus}`
                      : null,
                    normalized.runtime.stopReason
                      ? `stop=${normalized.runtime.stopReason}`
                      : null,
                    normalized.runtime.exitCode !== undefined &&
                    normalized.runtime.exitCode !== null
                      ? `exit=${normalized.runtime.exitCode}`
                      : null,
                    normalized.runtime.signal,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                }}
              </dd>
              <template v-if="normalized.runtime.toolCalls?.length">
                <dt class="ds-text-muted">{{ tx("Tool invocati") }}</dt>
                <dd class="ds-font-mono break-words">
                  {{ normalized.runtime.toolCalls.join(" → ") }}
                </dd>
              </template>
              <template v-if="normalized.runtime.trace?.length">
                <dt class="ds-text-muted">{{ tx("Traccia runtime") }}</dt>
                <dd>
                  <div class="ds-markdown">
                    <pre class="ds-font-mono ds-type-metadata">{{
                      JSON.stringify(normalized.runtime.trace, null, 2)
                    }}</pre>
                  </div>
                </dd>
              </template>
            </template>
            <template v-if="normalized.logging">
              <dt class="ds-text-muted">{{ tx("Stato registrazione") }}</dt>
              <dd class="ds-font-mono break-words">
                {{
                  tx("Persi: {value0} · Falliti: {value1}", {
                    value0: normalized.logging.droppedCount ?? 0,
                    value1: normalized.logging.failedCount ?? 0,
                  })
                }}
                <template v-if="normalized.logging.lastErrorCategory">
                  ({{ normalized.logging.lastErrorCategory }})
                </template>
              </dd>
            </template>
          </dl>
        </div>

        <div v-if="normalized.input" class="ds-stack-compact">
          <h3 class="ds-type-section ds-font-semibold">
            {{ tx("Dati di input pertinenti") }}
          </h3>
          <dl
            v-if="safeInputEntries.length"
            class="grid ds-grid-description ds-gap-related ds-type-body"
          >
            <template v-for="[key, value] in safeInputEntries" :key="key">
              <dt class="ds-text-muted ds-font-mono">{{ key }}</dt>
              <dd class="ds-font-mono break-words">{{ String(value) }}</dd>
            </template>
          </dl>
          <p v-else class="ds-type-body ds-text-muted">
            {{ tx("Nessun campo di input sicuro disponibile.") }}
          </p>
          <div
            v-if="normalized.input.omitted?.length"
            class="ds-bg-elevated ds-outline ds-border ds-radius-control ds-p-related ds-stack-micro"
          >
            <p class="ds-type-metadata ds-font-semibold">
              {{ tx("Campi omessi per sicurezza o dimensione") }}
            </p>
            <ul class="ds-stack-micro ds-type-metadata ds-text-muted">
              <li
                v-for="item in normalized.input.omitted"
                :key="item.field"
                class="ds-font-mono"
              >
                {{ item.field }} — {{ item.reason }}
              </li>
            </ul>
          </div>
        </div>

        <div v-if="normalized.error" class="ds-stack-compact">
          <h3 class="ds-type-section ds-font-semibold">
            {{ tx("Eccezione, cause annidate e stack trace") }}
          </h3>
          <div
            class="ds-bg-elevated ds-outline ds-border ds-radius-control ds-p-related ds-stack-micro"
          >
            <p class="ds-type-body ds-font-semibold ds-font-mono break-words">
              {{ normalized.error.name }}
              <template v-if="normalized.error.code">
                ({{ normalized.error.code }})
              </template>
              <template v-if="normalized.error.syscall">
                · {{ normalized.error.syscall }}
              </template>
            </p>
            <p v-if="normalized.error.message" class="ds-type-body break-words">
              {{ normalized.error.message }}
            </p>
            <p v-else class="ds-type-metadata ds-text-muted">
              {{ tx("Messaggio non disponibile o omesso.") }}
            </p>
          </div>

          <div v-if="appFrames.length" class="ds-stack-micro">
            <p class="ds-type-metadata ds-font-semibold">
              {{ tx("Posizioni applicative nello stack") }}
            </p>
            <div class="ds-markdown">
              <pre class="ds-font-mono ds-type-metadata">{{
                appFrames
                  .map((f) => `${f.fn ? `${f.fn} ` : ""}${f.location}`)
                  .join("\n")
              }}</pre>
            </div>
          </div>
          <p v-else class="ds-type-metadata ds-text-muted">
            {{
              normalized.error.stackStatus === "no-stack"
                ? tx("Stack trace non presente sull'errore catturato.")
                : tx("Nessun frame applicativo riconosciuto nello stack trace.")
            }}
          </p>

          <details
            v-if="dependencyFrames.length"
            class="ds-chat-details ds-stack-micro"
          >
            <summary
              class="flex items-center ds-gap-micro cursor-pointer ds-type-metadata ds-font-semibold"
            >
              <UIcon
                name="i-lucide-chevron-down"
                class="ds-size-icon-small ds-chat-details-chevron"
                aria-hidden="true"
              />
              <span>
                {{
                  tx("Frame delle dipendenze ({value0})", {
                    value0: dependencyFrames.length,
                  })
                }}
              </span>
            </summary>
            <div class="ds-markdown">
              <pre class="ds-font-mono ds-type-metadata">{{
                dependencyFrames
                  .map((f) => `${f.fn ? `${f.fn} ` : ""}${f.location}`)
                  .join("\n")
              }}</pre>
            </div>
          </details>

          <div v-if="normalized.error.causes?.length" class="ds-stack-related">
            <p class="ds-type-metadata ds-font-semibold">
              {{ tx("Cause annidate") }}
            </p>
            <div
              v-for="(cause, idx) in normalized.error.causes"
              :key="idx"
              class="ds-bg-surface ds-outline ds-border ds-radius-control ds-p-related ds-stack-micro"
            >
              <p class="ds-type-metadata ds-font-semibold ds-font-mono">
                #{{ idx + 1 }} · {{ cause.name }}
                <template v-if="cause.code"> ({{ cause.code }})</template>
                <template v-if="cause.syscall"> · {{ cause.syscall }}</template>
                <template v-if="cause.statusCode">
                  · HTTP {{ cause.statusCode }}
                </template>
              </p>
              <p v-if="cause.message" class="ds-type-body break-words">
                {{ cause.message }}
              </p>
              <p
                v-if="cause.frames?.length"
                class="ds-type-metadata ds-font-mono ds-text-muted break-all"
              >
                {{ cause.frames.map((f) => f.location).join(" ← ") }}
              </p>
            </div>
          </div>
        </div>

        <div
          v-if="normalized.missingContext?.length"
          class="ds-bg-elevated ds-outline ds-border ds-radius-control ds-p-related ds-stack-micro"
        >
          <p class="ds-type-metadata ds-font-semibold">
            {{ tx("Informazioni non disponibili") }}
          </p>
          <ul class="ds-stack-micro ds-type-metadata ds-text-muted">
            <li
              v-for="item in normalized.missingContext"
              :key="item.field"
              class="break-words"
            >
              <span class="ds-font-mono">{{ item.field }}</span> —
              {{ item.reason }}
            </li>
          </ul>
        </div>

        <details class="ds-chat-details ds-stack-micro">
          <summary
            class="flex items-center ds-gap-micro cursor-pointer ds-type-metadata ds-font-semibold"
          >
            <UIcon
              name="i-lucide-chevron-down"
              class="ds-size-icon-small ds-chat-details-chevron"
              aria-hidden="true"
            />
            <span>{{ tx("Mostra payload JSON sanificato") }}</span>
          </summary>
          <div class="ds-markdown">
            <pre class="ds-font-mono ds-type-metadata">{{
              rawSanitizedJson
            }}</pre>
          </div>
        </details>

        <AppFormActions>
          <UButton color="neutral" variant="outline" @click="emit('close')">
            {{ tx("Chiudi") }}
          </UButton>
        </AppFormActions>
      </div>
    </template>
  </AppModal>
</template>
