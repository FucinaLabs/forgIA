<script setup lang="ts">
import type {
  AdminMetricsResponse,
  MetricsWindow,
} from "#shared/types/metrics";

const props = defineProps<{
  data?: AdminMetricsResponse;
  window: MetricsWindow;
  loading: boolean;
}>();

const { tx } = useAppLocale();

function formatBytes(bytes: number | undefined) {
  if (bytes === undefined) return "—";
  const mib = bytes / (1024 * 1024);
  return `${mib.toFixed(1)} MiB`;
}

function formatDuration(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatTokens(count: number) {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

const workerColumns = computed(() => [
  { accessorKey: "address", header: tx("Indirizzo worker") },
  { accessorKey: "status", header: tx("Stato") },
  { accessorKey: "turns", header: tx("Turni (ok / errori)") },
  { accessorKey: "memory", header: tx("Memoria RSS") },
  { accessorKey: "uptime", header: tx("Uptime") },
]);

const providerColumns = computed(() => [
  { accessorKey: "provider", header: tx("Provider") },
  { accessorKey: "model", header: tx("Modello") },
  { accessorKey: "total", header: tx("Turni") },
  { accessorKey: "avgDurationMs", header: tx("Latenza media") },
  { accessorKey: "tokens", header: tx("Token (in / out)") },
]);

const errorColumns = computed(() => [
  { accessorKey: "code", header: tx("Codice errore") },
  { accessorKey: "count", header: tx("Occorrenze") },
]);

const configColumns = computed(() => [
  { accessorKey: "variable", header: tx("Variabile ENV") },
  { accessorKey: "description", header: tx("Impostazione") },
  { accessorKey: "value", header: tx("Valore attivo") },
]);

const runtimeConfigRows = computed(() => {
  const snap = props.data?.runtime.snapshot;
  if (!snap) return [];
  const workerToolCalls = snap.workers.find(
    (w) => typeof w.maxToolCalls === "number",
  )?.maxToolCalls;
  return [
    {
      variable: "FORGIA_AI_WORKERS",
      description: tx("Worker AI simultanei"),
      value: String(snap.config.concurrency),
    },
    {
      variable: "FORGIA_AI_QUEUE_LIMIT",
      description: tx("Limite coda FIFO"),
      value: String(snap.config.queueLimit),
    },
    {
      variable: "FORGIA_AI_QUEUE_TIMEOUT_MS",
      description: tx("Timeout attesa in coda"),
      value: formatDuration(snap.config.queueTimeoutMs),
    },
    {
      variable: "FORGIA_PI_TIMEOUT_MS",
      description: tx("Timeout singolo turno"),
      value: formatDuration(snap.config.timeoutMs),
    },
    ...(typeof workerToolCalls === "number"
      ? [
          {
            variable: "FORGIA_AI_MAX_TOOL_CALLS",
            description: tx("Limite chiamate tool per turno"),
            value: String(workerToolCalls),
          },
        ]
      : []),
    ...(snap.config.fixtureMode
      ? [
          {
            variable: "FORGIA_PI_FIXTURE",
            description: tx("Modalità provider fixture"),
            value: tx("Attiva"),
          },
        ]
      : []),
  ];
});

const queueRatioWarning = computed(() => {
  const snap = props.data?.runtime.snapshot;
  if (!snap || snap.config.queueLimit <= 0) return false;
  return snap.live.queuedTurns / snap.config.queueLimit >= 0.75;
});

const summaryCards = computed(() => {
  const s = props.data?.summary;
  if (!s) return [];
  return [
    {
      label: tx("Turni totali"),
      info: tx(
        "Numero complessivo di richieste inviate all'AI nel periodo selezionato (prima domanda e risposte successive), indipendentemente dall'esito.",
      ),
      value: String(s.turnsTotal),
      hint: tx("Successo: {value}%", { value: s.successRatePercent }),
    },
    {
      label: tx("Rifiuti busy / Timeout"),
      info: tx(
        "Busy indica i turni rifiutati perché tutti i worker e la coda erano pieni (runtime-busy). Timeout indica i turni scaduti in attesa in coda o durante l'elaborazione.",
      ),
      value: `${s.turnsBusy} / ${s.turnsTimeout}`,
      hint: tx("Altri errori: {value}", { value: s.turnsFailed }),
    },
    {
      label: tx("Latenza media / P95"),
      info: tx(
        "Tempo medio di risposta dell'AI. P95 indica il tempo massimo impiegato da quasi tutti i turni (19 su 20), escludendo i casi più lenti.",
      ),
      value: `${formatDuration(s.avgDurationMs)} / ${formatDuration(s.p95DurationMs)}`,
      hint: tx("Durata complessiva turno"),
    },
    {
      label: tx("Token consumati"),
      info: tx(
        "Totale dei token inviati al modello (In) e generati dal modello (Out) nei turni del periodo selezionato.",
      ),
      value: formatTokens(s.inputTokens + s.outputTokens),
      hint: tx("In: {value0} · Out: {value1}", {
        value0: formatTokens(s.inputTokens),
        value1: formatTokens(s.outputTokens),
      }),
    },
  ];
});

const runtimeCards = computed(() => {
  const snap = props.data?.runtime.snapshot;
  if (!snap) return [];
  return [
    {
      label: tx("Turni attivi / Worker"),
      info: tx(
        "Quanti turni AI sono in elaborazione in questo istante rispetto ai worker disponibili in parallelo.",
      ),
      value: `${snap.live.activeTurns} / ${snap.config.concurrency}`,
      hint: tx("Worker rilevati: {value}", { value: snap.workers.length }),
    },
    {
      label: tx("Coda attuale / Limite"),
      info: tx(
        "Quante richieste stanno aspettando un worker libero rispetto al massimo consentito in coda prima di restituire runtime-busy.",
      ),
      value: `${snap.live.queuedTurns} / ${snap.config.queueLimit}`,
      hint: tx("Picco coda dall'avvio: {value}", {
        value: snap.live.maxQueueDepth,
      }),
    },
    {
      label: tx("Memoria coordinator (RSS)"),
      info: tx(
        "RAM totale occupata dal processo coordinator che gestisce la coda e smista i turni ai worker. Heap è la parte usata da JavaScript.",
      ),
      value: formatBytes(snap.memory.rssBytes),
      hint: tx("Heap: {value}", {
        value: formatBytes(snap.memory.heapUsedBytes),
      }),
    },
    {
      label: tx("Contatori dall'avvio"),
      info: tx(
        "Turni completati con successo rispetto al totale ricevuto dall'ultimo avvio del coordinator (si azzera al riavvio).",
      ),
      value: `${snap.counters.turnsSucceeded} / ${snap.counters.turnsTotal}`,
      hint: tx("Busy: {value0} · Timeout coda: {value1}", {
        value0: snap.counters.turnsBusy,
        value1: snap.counters.queueTimedOut,
      }),
    },
  ];
});
</script>

<template>
  <div class="min-w-0 ds-stack-section">
    <p v-if="loading && !data" role="status">
      {{ tx("Caricamento…") }}
    </p>

    <template v-if="data">
      <div class="grid min-w-0 ds-gap-related sm:grid-cols-2 lg:grid-cols-4">
        <div
          v-for="card in summaryCards"
          :key="card.label"
          class="ds-bg-elevated ds-outline ds-border ds-radius-container ds-p-related ds-stack-micro"
        >
          <div class="flex items-center ds-gap-micro">
            <span class="ds-type-metadata ds-text-muted">{{ card.label }}</span>
            <UTooltip :ui="{ content: 'h-auto py-1.5 px-2.5' }">
              <button
                type="button"
                class="ds-text-muted inline-flex cursor-pointer items-center"
                :aria-label="card.info"
              >
                <UIcon name="i-lucide-info" class="size-3.5" aria-hidden="true" />
              </button>
              <template #content>
                <p class="max-w-64 whitespace-normal leading-snug">
                  {{ card.info }}
                </p>
              </template>
            </UTooltip>
          </div>
          <p class="ds-type-metric ds-font-mono">{{ card.value }}</p>
          <span class="ds-type-metadata ds-text-muted">{{ card.hint }}</span>
        </div>
      </div>

      <div class="grid min-w-0 ds-gap-section lg:grid-cols-2">
        <MonitorMetricsChart
          :title="tx('Andamento turni ed errori')"
          :subtitle="tx('Turni completati, rifiuti busy e timeout nel periodo')"
          kind="turns"
          :window="window"
          :series="data.series"
        />
        <MonitorMetricsChart
          :title="tx('Latenza turni (media e P95)')"
          :subtitle="tx('Tempo di elaborazione in millisecondi')"
          kind="latency"
          :window="window"
          :series="data.series"
        />
      </div>

      <AppSection
        v-if="data.runtime.snapshot || data.runtime.error"
        :title="tx('Stato live del pool runtime')"
        class="ds-stack-section"
      >
        <div
          v-if="!data.runtime.available"
          class="ds-bg-elevated ds-outline ds-border ds-radius-container ds-p-related flex items-center ds-gap-related"
        >
          <AppStatusBadge status="warning" icon="i-lucide-unplug">
            {{ tx("Coordinator non raggiungibile") }}
          </AppStatusBadge>
          <span class="ds-type-metadata ds-text-muted ds-font-mono">
            {{ data.runtime.error || "unavailable" }}
          </span>
        </div>

        <template v-else-if="data.runtime.snapshot">
          <dl class="grid min-w-0 ds-gap-related sm:grid-cols-2 lg:grid-cols-4">
            <div
              v-for="card in runtimeCards"
              :key="card.label"
              class="ds-bg-elevated ds-outline ds-border ds-radius-container ds-p-related ds-stack-micro"
            >
              <dt class="flex items-center ds-gap-micro">
                <span class="ds-type-metadata ds-text-muted">
                  {{ card.label }}
                </span>
                <UTooltip :ui="{ content: 'h-auto py-1.5 px-2.5' }">
                  <button
                    type="button"
                    class="ds-text-muted inline-flex cursor-pointer items-center"
                    :aria-label="card.info"
                  >
                    <UIcon
                      name="i-lucide-info"
                      class="size-3.5"
                      aria-hidden="true"
                    />
                  </button>
                  <template #content>
                    <p class="max-w-64 whitespace-normal leading-snug">
                      {{ card.info }}
                    </p>
                  </template>
                </UTooltip>
              </dt>
              <dd class="ds-type-metric ds-font-mono">{{ card.value }}</dd>
              <dd class="ds-type-metadata ds-text-muted">{{ card.hint }}</dd>
            </div>
          </dl>

          <AppDataTable
            :search="false"
            :paginate="false"
            :data="data.runtime.snapshot.workers"
            :columns="workerColumns"
            :caption="tx('Worker AI attivi nel pool')"
          >
            <template #address-cell="{ row }">
              <span class="ds-font-mono">{{ row.original.address }}</span>
            </template>
            <template #status-cell="{ row }">
              <AppStatusBadge
                :status="
                  row.original.status === 'unreachable'
                    ? 'error'
                    : row.original.busy
                      ? 'warning'
                      : 'success'
                "
                :icon="
                  row.original.status === 'unreachable'
                    ? 'i-lucide-octagon-alert'
                    : row.original.busy
                      ? 'i-lucide-cpu'
                      : 'i-lucide-check-circle'
                "
              >
                {{
                  row.original.status === "unreachable"
                    ? tx("Non raggiungibile")
                    : row.original.busy
                      ? tx("Occupato ({value})", {
                          value: row.original.stage || "thinking",
                        })
                      : tx("Idle")
                }}
              </AppStatusBadge>
            </template>
            <template #turns-cell="{ row }">
              <span class="ds-font-mono">
                {{ row.original.turnsCompleted ?? 0 }} /
                {{ row.original.turnsFailed ?? 0 }}
              </span>
            </template>
            <template #memory-cell="{ row }">
              <span class="ds-font-mono">{{
                formatBytes(row.original.memory?.rssBytes)
              }}</span>
            </template>
            <template #uptime-cell="{ row }">
              <span class="ds-font-mono">
                {{
                  row.original.uptimeSeconds !== undefined
                    ? `${row.original.uptimeSeconds}s`
                    : "—"
                }}
              </span>
            </template>
          </AppDataTable>

          <div class="flex flex-wrap items-center ds-gap-related">
            <AppStatusBadge status="success" icon="i-lucide-check-circle">
              {{ tx("Idle") }}
            </AppStatusBadge>
            <AppStatusBadge status="warning" icon="i-lucide-cpu">
              {{ tx("Occupato") }}
            </AppStatusBadge>
            <AppStatusBadge status="error" icon="i-lucide-octagon-alert">
              {{ tx("Non raggiungibile") }}
            </AppStatusBadge>
          </div>
        </template>
      </AppSection>

      <div class="grid min-w-0 ds-gap-section lg:grid-cols-2">
        <AppSection
          :title="tx('Consumi per provider e modello')"
          class="ds-stack-section"
        >
          <AppDataTable
            :search="false"
            :paginate="false"
            :data="data.providers"
            :columns="providerColumns"
            :caption="tx('Consumi per provider e modello')"
          >
            <template #avgDurationMs-cell="{ row }">
              <span class="ds-font-mono">{{
                formatDuration(row.original.avgDurationMs)
              }}</span>
            </template>
            <template #tokens-cell="{ row }">
              <span class="ds-font-mono">
                {{ formatTokens(row.original.inputTokens) }} /
                {{ formatTokens(row.original.outputTokens) }}
              </span>
            </template>
          </AppDataTable>
        </AppSection>

        <AppSection
          :title="tx('Errori e rifiuti recenti')"
          class="ds-stack-section"
        >
          <AppDataTable
            :search="false"
            :paginate="false"
            :data="data.errors"
            :columns="errorColumns"
            :caption="tx('Errori e rifiuti recenti')"
          >
            <template #code-cell="{ row }">
              <UBadge color="neutral" variant="soft">{{
                row.original.code
              }}</UBadge>
            </template>
          </AppDataTable>
        </AppSection>
      </div>
    </template>
  </div>
</template>
