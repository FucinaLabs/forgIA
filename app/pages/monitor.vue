<script setup lang="ts">
import type {
  DiagnosticEntry,
  DiagnosticKind,
  DiagnosticSource,
} from "#shared/types/diagnostics";
import type { MetricsScope, MetricsWindow } from "#shared/types/metrics";
import { actionLabels } from "#shared/audit/actions";
import { auditCapabilityLabel } from "~/utils/audit";
import { useDiagnostics } from "~/composables/useDiagnostics";
import { useAdminMetrics } from "~/composables/useAdminMetrics";
import { useMonitorSettings } from "~/composables/useMonitorSettings";
import {
  readEnumParam,
  readIntParam,
  readPageSizeParam,
  readStringParam,
} from "~/utils/url-filters";

const { tx, formatDate } = useAppLocale();
const notice = useAppNotification();
const { identity } = useIdentity();
const hydrationReady = useHydrationReady();
const runtimeConfig = useRuntimeConfig();
const diagnosticsEnabled = computed(
  () =>
    runtimeConfig.public.diagnosticsEnabled !== false &&
    String(runtimeConfig.public.diagnosticsEnabled) !== "false",
);

useHead({
  get title() {
    return tx("Monitor · ForgIA");
  },
});

const route = useRoute();
const rawSection = readEnumParam(
  route.query,
  "section",
  ["logs", "technical", "metrics"],
  "logs",
);
const initialSection =
  rawSection === "metrics"
    ? "metrics"
    : diagnosticsEnabled.value && rawSection === "technical"
      ? "technical"
      : "logs";
const initialWindow = readEnumParam(
  route.query,
  "window",
  ["1h", "24h", "7d", "30d"],
  "24h",
);
const initialScope = readEnumParam(
  route.query,
  "scope",
  ["company", "installation"],
  "company",
);
const initialQuery = readStringParam(route.query, "q");
const initialKind = readEnumParam(
  route.query,
  "kind",
  ["all", "unexpected", "handled", "expected", "logging-failed"],
  "all",
);
const initialSource = readEnumParam(
  route.query,
  "source",
  ["all", "server", "interview"],
  "all",
);
const initialPage = readIntParam(route.query, "page", 1);
const initialPageSize = readPageSizeParam(route.query, "pageSize", 50);

const section = ref<"logs" | "technical" | "metrics">(initialSection);
const metricsWindow = ref<MetricsWindow>(initialWindow);
const scope = ref<"company" | "installation">(
  initialScope === "installation" && identity.value?.user?.isInstallationAdmin
    ? "installation"
    : "company",
);
const metricsScope = ref<MetricsScope>(
  initialScope === "installation" && identity.value?.user?.isInstallationAdmin
    ? "installation"
    : "company",
);
const page = ref(initialSection === "logs" ? initialPage : 1);
const pageSize = ref<number>(initialSection === "logs" ? initialPageSize : 50);
watch(pageSize, () => {
  page.value = 1;
});
const filters = ref<Record<string, string>>(
  initialSection === "logs" && initialQuery ? { q: initialQuery } : {},
);
const search = ref(initialSection === "logs" ? initialQuery : "");
const diagnosticSearch = ref(
  initialSection === "technical" ? initialQuery : "",
);
const diagnosticQueryInput = ref(
  initialSection === "technical" ? initialQuery : "",
);
const diagnosticKind = ref<"all" | DiagnosticKind>(initialKind);
const diagnosticSource = ref<"all" | DiagnosticSource>(initialSource);
const diagnosticPage = ref(initialSection === "technical" ? initialPage : 1);
const diagnosticPageSize = ref<number>(
  initialSection === "technical" ? initialPageSize : 50,
);
const selectedDiagnostic = ref<DiagnosticEntry | null>(null);

const { syncToUrl } = useUrlQuerySync(() => {
  if (section.value === "metrics") {
    return {
      section: "metrics",
      window: metricsWindow.value === "24h" ? undefined : metricsWindow.value,
      scope: metricsScope.value === "company" ? undefined : metricsScope.value,
      q: undefined,
      kind: undefined,
      source: undefined,
      page: undefined,
      pageSize: undefined,
    };
  }
  if (section.value === "technical" && diagnosticsEnabled.value) {
    return {
      section: "technical",
      window: undefined,
      scope: undefined,
      q: diagnosticSearch.value.trim() || undefined,
      kind: diagnosticKind.value === "all" ? undefined : diagnosticKind.value,
      source:
        diagnosticSource.value === "all" ? undefined : diagnosticSource.value,
      page: diagnosticPage.value === 1 ? undefined : diagnosticPage.value,
      pageSize:
        diagnosticPageSize.value === 50 ? undefined : diagnosticPageSize.value,
    };
  }
  return {
    section: undefined,
    window: undefined,
    scope: scope.value === "company" ? undefined : scope.value,
    q: filters.value.q?.trim() || undefined,
    kind: undefined,
    source: undefined,
    page: page.value === 1 ? undefined : page.value,
    pageSize: pageSize.value === 50 ? undefined : pageSize.value,
  };
});

watch(
  [
    section,
    diagnosticPageSize,
    diagnosticSearch,
    diagnosticKind,
    diagnosticSource,
  ],
  () => {
    diagnosticPage.value = 1;
  },
);
watch(
  filters,
  () => {
    page.value = 1;
  },
  { deep: true },
);

const columns = computed(() => [
  { accessorKey: "action", header: tx("Azione") },
  { accessorKey: "actor", header: tx("Autore") },
  { accessorKey: "target", header: tx("Destinatario") },
  { accessorKey: "createdAt", header: tx("Data (UTC)") },
]);

watch(scope, () => {
  page.value = 1;
});
watch(
  [
    section,
    scope,
    metricsWindow,
    metricsScope,
    page,
    pageSize,
    filters,
    diagnosticPage,
    diagnosticPageSize,
    diagnosticSearch,
    diagnosticKind,
    diagnosticSource,
  ],
  () => {
    syncToUrl();
  },
  { deep: true },
);

const { data, error, isPending, isFetching, isPlaceholderData, refetch } =
  useAuditLog(scope, page, filters, pageSize);

const monitorSettings = useMonitorSettings();
const canEditMonitorSettings = computed(
  () => identity.value?.user?.isInstallationAdmin === true,
);
const auditEnabled = computed(
  () => monitorSettings.settings.value?.auditEnabled ?? true,
);
const diagnosticsEnabledSetting = computed(
  () => monitorSettings.settings.value?.diagnosticsEnabled ?? false,
);
const metricsEnabled = computed(
  () => monitorSettings.settings.value?.metricsEnabled ?? false,
);
const settingsModalOpen = ref(false);
const currentSectionEnabled = computed(() =>
  section.value === "metrics"
    ? metricsEnabled.value
    : section.value === "technical"
      ? diagnosticsEnabledSetting.value
      : auditEnabled.value,
);
const currentSectionTitle = computed(() =>
  section.value === "metrics"
    ? tx("Metriche")
    : section.value === "technical"
      ? tx("Log tecnici")
      : tx("Audit"),
);
const currentSectionIcon = computed(() =>
  section.value === "metrics"
    ? "i-lucide-activity"
    : section.value === "technical"
      ? "i-lucide-terminal"
      : "i-lucide-scroll-text",
);
const currentSectionRetention = computed(() => {
  const s = monitorSettings.settings.value;
  if (!s) return null;
  return section.value === "metrics"
    ? s.metricsRetentionDays
    : section.value === "technical"
      ? s.diagnosticsRetentionDays
      : s.auditRetentionDays;
});

async function saveCurrentSectionSettings(payload: {
  enabled: boolean;
  retentionDays: number | null;
}) {
  if (section.value === "metrics") {
    await monitorSettings.save({
      metricsEnabled: payload.enabled,
      metricsRetentionDays: payload.retentionDays,
    });
  } else if (section.value === "technical") {
    await monitorSettings.save({
      diagnosticsEnabled: payload.enabled,
      diagnosticsRetentionDays: payload.retentionDays,
    });
  } else {
    await monitorSettings.save({
      auditEnabled: payload.enabled,
      auditRetentionDays: payload.retentionDays,
    });
  }
  notice.show({
    title: tx("Impostazioni Monitor salvate."),
    color: "success",
  });
}

const metricsRefreshMs = ref<number>(15000);

const metrics = useAdminMetrics(
  computed(
    () =>
      hydrationReady.value &&
      section.value === "metrics" &&
      metricsEnabled.value,
  ),
  metricsWindow,
  metricsScope,
  metricsRefreshMs,
);

const metricsPressureWarning = computed(() => {
  const m = metrics.data.value;
  if (!m) return false;
  const latestBusy = m.series.at(-1)?.busy ?? 0;
  if (latestBusy > 0) return true;
  const snap = m.runtime.snapshot;
  if (!snap || snap.config.queueLimit <= 0) return false;
  return snap.live.queuedTurns / snap.config.queueLimit >= 0.75;
});

function formatRuntimeDuration(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

const runtimeConfigColumns = computed(() => [
  { accessorKey: "variable", header: tx("Variabile ENV") },
  { accessorKey: "description", header: tx("Impostazione") },
  { accessorKey: "value", header: tx("Valore attivo") },
]);

const runtimeConfigRows = computed(() => {
  const snap = metrics.data.value?.runtime.snapshot;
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
      value: formatRuntimeDuration(snap.config.queueTimeoutMs),
    },
    {
      variable: "FORGIA_PI_TIMEOUT_MS",
      description: tx("Timeout singolo turno"),
      value: formatRuntimeDuration(snap.config.timeoutMs),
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

const refreshOptions = computed(() => [
  { label: tx("5 s"), value: 5000 },
  { label: tx("15 s"), value: 15000 },
  { label: tx("30 s"), value: 30000 },
  { label: tx("60 s"), value: 60000 },
  { label: tx("Manuale"), value: 0 },
]);

const windowOptions = computed(() => [
  { label: tx("Ultima ora"), value: "1h" },
  { label: tx("Ultime 24 ore"), value: "24h" },
  { label: tx("Ultimi 7 giorni"), value: "7d" },
  { label: tx("Ultimi 30 giorni"), value: "30d" },
]);

const technical = useDiagnostics(
  computed(
    () =>
      hydrationReady.value &&
      diagnosticsEnabled.value &&
      section.value === "technical",
  ),
  diagnosticPage,
  diagnosticPageSize,
  diagnosticSearch,
  diagnosticKind,
  diagnosticSource,
);
watch(section, (value, previous) => {
  if (
    value === "technical" &&
    previous !== "technical" &&
    diagnosticsEnabled.value
  )
    void technical.refetch();
});

const diagnosticColumns = computed(() => [
  { accessorKey: "summary", header: tx("Evento e causa") },
  { accessorKey: "context", header: tx("Richiesta e posizione") },
  { accessorKey: "referenceId", header: tx("Riferimento") },
  { accessorKey: "createdAt", header: tx("Data (UTC)") },
  { id: "actions", header: tx("Azioni") },
]);

const kindOptions = computed(() => [
  { label: tx("Tutti i tipi"), value: "all" },
  { label: tx("Eccezione imprevista"), value: "unexpected" },
  { label: tx("Errore gestito"), value: "handled" },
  { label: tx("Errore previsto"), value: "expected" },
  { label: tx("Registrazione fallita"), value: "logging-failed" },
]);

const sourceOptions = computed(() => [
  { label: tx("Tutte le origini"), value: "all" },
  { label: tx("Server"), value: "server" },
  { label: tx("Intervista AI"), value: "interview" },
]);

const scopes = computed(() => [
  { label: tx("Organizzazione selezionata"), value: "company" },
  ...(identity.value?.user?.isInstallationAdmin
    ? [{ label: tx("Installazione"), value: "installation" }]
    : []),
]);

function kindBadge(kind: DiagnosticKind) {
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

function firstAppFrame(entry: DiagnosticEntry) {
  return entry.normalized.error?.frames?.find((f) => f.origin === "app")
    ?.location;
}

function applyCorrelationFilter(id: string) {
  diagnosticQueryInput.value = id;
  diagnosticSearch.value = id;
}
</script>
<template>
  <section>
    <AppPageHeading :title="tx('Monitor')">
      <UButton
        v-if="
          hydrationReady &&
          currentSectionEnabled &&
          canEditMonitorSettings &&
          monitorSettings.settings.value
        "
        color="neutral"
        variant="outline"
        icon="i-lucide-settings"
        :label="tx('Configura')"
        @click="settingsModalOpen = true"
      />
      <UButton
        v-if="hydrationReady && currentSectionEnabled"
        :loading="
          hydrationReady &&
          (section === 'metrics'
            ? metrics.isFetching.value
            : section === 'technical'
              ? technical.isFetching.value
              : isFetching)
        "
        @click="
          section === 'metrics'
            ? metrics.refetch()
            : section === 'technical'
              ? technical.refetch()
              : refetch()
        "
        >{{ section === "metrics" ? tx("Aggiorna") : tx("Aggiorna log")
        }}<template #leading>
          <UIcon
            :name="
              hydrationReady &&
              (section === 'metrics'
                ? metrics.isFetching.value
                : section === 'technical'
                  ? technical.isFetching.value
                  : isFetching)
                ? 'i-lucide-loader-circle'
                : 'i-lucide-refresh-cw'
            "
            class="ds-size-icon"
            :class="
              hydrationReady &&
              (section === 'metrics'
                ? metrics.isFetching.value
                : section === 'technical'
                  ? technical.isFetching.value
                  : isFetching)
                ? 'motion-safe:animate-spin'
                : ''
            "
            aria-hidden="true"
          /> </template
      ></UButton>
    </AppPageHeading>
    <AppSection variant="framed" class="ds-stack-section">
      <AppNotice
        v-if="section === 'logs' && error"
        :trigger="error"
        color="error"
        :title="tx('Impossibile caricare il registro.')"
        :actions="[
          { label: tx('Riprova caricamento'), onClick: () => refetch() },
        ]"
      />
      <AppNotice
        v-if="section === 'technical' && technical.error.value"
        :trigger="technical.error.value"
        color="error"
        :title="tx('Impossibile caricare il registro.')"
      />
      <AppNotice
        v-if="section === 'metrics' && metrics.error.value"
        :trigger="metrics.error.value"
        color="error"
        :title="tx('Impossibile caricare le metriche.')"
        :actions="[
          {
            label: tx('Riprova caricamento'),
            onClick: () => metrics.refetch(),
          },
        ]"
      />
      <p v-if="section === 'logs' && isPending" role="status">
        {{ tx("Caricamento…") }}
      </p>
      <div
        class="min-w-0 ds-stack-section"
        :aria-busy="
          hydrationReady &&
          (section === 'metrics'
            ? metrics.isFetching.value
            : section === 'technical'
              ? technical.isFetching.value
              : isFetching)
        "
      >
        <div class="ds-divider-bottom ds-pb-compact ds-mb-compact">
          <UTabs
            v-model="section"
            :content="false"
            class="w-fit"
            :items="[
              {
                label: tx('Audit'),
                value: 'logs',
                icon: 'i-lucide-scroll-text',
                badge: !error && !isPlaceholderData ? data?.total : undefined,
              },
              ...(diagnosticsEnabled && identity?.user?.isAdmin
                ? [
                    {
                      label: tx('Log tecnici'),
                      value: 'technical',
                      icon: 'i-lucide-terminal',
                      badge: !technical.error.value
                        ? technical.data.value?.total
                        : undefined,
                    },
                  ]
                : []),
              ...(identity?.user?.isAdmin
                ? [
                    {
                      label: tx('Metriche'),
                      value: 'metrics',
                      icon: 'i-lucide-activity',
                      ...(metricsPressureWarning
                        ? {
                            ui: {
                              leadingIcon: 'text-warning',
                              label: 'text-warning',
                            },
                          }
                        : {}),
                    },
                  ]
                : []),
            ]"
            :aria-label="tx('Sezioni di Monitor')"
          />
        </div>
        <AppToolbar v-if="hydrationReady && currentSectionEnabled">
          <AppSelectMenu
            v-if="section === 'logs'"
            v-model="scope"
            :filter-label="tx('Ambito')"
            :items="scopes"
            :aria-label="tx('Ambito del registro')"
            class="w-full sm:ds-w-picker"
          />
          <template v-else-if="section === 'metrics'">
            <AppSelectMenu
              v-model="metricsWindow"
              :filter-label="tx('Periodo')"
              :items="windowOptions"
              :aria-label="tx('Finestra temporale metriche')"
              class="w-full sm:ds-w-picker"
            />
            <AppSelectMenu
              v-model="metricsScope"
              :filter-label="tx('Ambito')"
              :items="scopes"
              :aria-label="tx('Ambito metriche')"
              class="w-full sm:ds-w-picker"
            />
            <AppSelectMenu
              v-model="metricsRefreshMs"
              :filter-label="tx('Aggiornamento')"
              :items="refreshOptions"
              :aria-label="tx('Intervallo aggiornamento metriche')"
              class="w-full sm:ds-w-picker"
            />
            <div
              v-if="metricsPressureWarning || runtimeConfigRows.length"
              class="flex flex-wrap items-center ds-gap-related sm:ml-auto"
            >
              <UTooltip v-if="metricsPressureWarning">
                <div class="inline-flex cursor-pointer items-center">
                  <AppStatusBadge
                    status="warning"
                    icon="i-lucide-triangle-alert"
                  >
                    {{ tx("Pressione sulla coda runtime rilevata") }}
                  </AppStatusBadge>
                </div>
                <template #content>
                  <p class="ds-max-w-filter whitespace-normal leading-snug">
                    {{
                      tx(
                        "Rifiuti runtime-busy nella finestra: {value}. Valuta di aumentare FORGIA_AI_WORKERS o FORGIA_AI_QUEUE_LIMIT.",
                        { value: metrics.data.value?.summary.turnsBusy ?? 0 },
                      )
                    }}
                  </p>
                </template>
              </UTooltip>

              <UPopover
                v-if="runtimeConfigRows.length"
                :content="{ align: 'end', side: 'bottom' }"
              >
                <UButton
                  color="neutral"
                  variant="outline"
                  icon="i-lucide-settings"
                  :label="tx('Variabili ENV')"
                />
                <template #content>
                  <div class="ds-p-related ds-viewport-width overflow-x-auto">
                    <AppDataTable
                      :search="false"
                      :paginate="false"
                      :data="runtimeConfigRows"
                      :columns="runtimeConfigColumns"
                      :caption="tx('Configurazione runtime attiva')"
                    >
                      <template #variable-cell="{ row }">
                        <span class="ds-font-mono">{{
                          row.original.variable
                        }}</span>
                      </template>
                      <template #value-cell="{ row }">
                        <UBadge color="neutral" variant="soft">
                          <span class="ds-font-mono">{{
                            row.original.value
                          }}</span>
                        </UBadge>
                      </template>
                    </AppDataTable>
                  </div>
                </template>
              </UPopover>
            </div>
          </template>
          <template v-else>
            <AppSelectMenu
              v-model="diagnosticKind"
              :filter-label="tx('Tipo')"
              :items="kindOptions"
              :aria-label="tx('Tipo di evento tecnico')"
              class="w-full sm:ds-w-picker"
            />
            <AppSelectMenu
              v-model="diagnosticSource"
              :filter-label="tx('Origine')"
              :items="sourceOptions"
              :aria-label="tx('Origine evento tecnico')"
              class="w-full sm:ds-w-picker"
            />
          </template>
          <AppSearch
            v-if="section === 'logs'"
            class="sm:ml-auto"
            v-model="search"
            @search="filters = { ...filters, q: $event }"
            :aria-label="tx('Cerca nel registro')"
            :placeholder="tx('Cerca nel registro')"
            :maxlength="160"
          />
          <AppSearch
            v-else-if="section === 'technical'"
            class="sm:ml-auto"
            v-model="diagnosticQueryInput"
            @search="diagnosticSearch = $event"
            :aria-label="tx('Cerca nei log tecnici')"
            :placeholder="tx('Messaggio, percorso, riferimento o codice')"
            :maxlength="160"
          />
        </AppToolbar>
        <AppDataTable
          v-if="hydrationReady && section === 'logs' && auditEnabled"
          :search="false"
          :paginate="false"
          :loading="isFetching"
          :data="data?.items || []"
          :columns="columns"
          :caption="tx('Log')"
        >
          <template #action-cell="{ row }"
            ><span>{{
              tx(actionLabels[row.original.action] || row.original.action)
            }}</span>
            <p
              v-if="row.original.capabilityId || row.original.profileName"
              class="ds-mt-micro ds-type-metadata ds-text-muted"
            >
              {{
                row.original.capabilityId
                  ? auditCapabilityLabel(row.original.capabilityId, tx)
                  : ""
              }}
              {{
                row.original.profileName
                  ? row.original.profileCustomName
                    ? row.original.profileName
                    : tx(row.original.profileName)
                  : ""
              }}
            </p></template
          >
          <template #createdAt-cell="{ row }">{{
            formatDate(row.original.createdAt)
          }}</template>
        </AppDataTable>
        <AppTableFooter
          v-if="hydrationReady && section === 'logs' && auditEnabled && data"
          :total="data.total"
          :page="page"
          :page-size="pageSize"
          :busy="isFetching"
          @page="page = $event"
          @page-size="pageSize = $event"
        />
        <template
          v-if="
            hydrationReady &&
            diagnosticsEnabled &&
            diagnosticsEnabledSetting &&
            section === 'technical' &&
            identity?.user?.isAdmin
          "
        >
          <div
            v-if="
              technical.data.value?.loggingStatus &&
              (technical.data.value.loggingStatus.droppedCount > 0 ||
                technical.data.value.loggingStatus.failedCount > 0)
            "
            class="ds-bg-elevated ds-outline ds-border ds-radius-container ds-p-related flex flex-wrap items-center ds-gap-related"
          >
            <AppStatusBadge status="warning" icon="i-lucide-circle-alert">
              {{ tx("Registrazione log parzialmente degradata") }}
            </AppStatusBadge>
            <span class="ds-type-metadata ds-text-muted">
              {{
                tx(
                  "Eventi omessi per limite di frequenza: {value0} · Errori di salvataggio: {value1}",
                  {
                    value0: technical.data.value.loggingStatus.droppedCount,
                    value1: technical.data.value.loggingStatus.failedCount,
                  },
                )
              }}
            </span>
          </div>
          <p class="ds-type-metadata ds-text-muted">
            {{
              tx(
                "Eventi diagnostici registrati da ForgIA, conservati fino a 30 giorni. I log completi dei container restano disponibili a chi gestisce il server.",
              )
            }}
          </p>
          <AppDataTable
            v-if="!technical.error.value"
            :search="false"
            :paginate="false"
            :loading="technical.isFetching.value"
            :data="technical.data.value?.items || []"
            :columns="diagnosticColumns"
            :caption="tx('Log tecnici')"
          >
            <template #summary-cell="{ row }">
              <div class="min-w-0 ds-stack-micro">
                <div class="flex flex-wrap items-center ds-gap-micro">
                  <AppStatusBadge
                    :status="kindBadge(row.original.normalized.kind).status"
                    :icon="kindBadge(row.original.normalized.kind).icon"
                  >
                    {{ kindBadge(row.original.normalized.kind).label }}
                  </AppStatusBadge>
                  <UBadge color="neutral" variant="soft">
                    {{ row.original.normalized.category }}
                  </UBadge>
                </div>
                <p class="ds-type-body ds-font-medium ds-clamp-2 break-words">
                  {{ row.original.normalized.summary }}
                </p>
                <p
                  v-if="row.original.normalized.operation"
                  class="ds-type-metadata ds-text-muted ds-font-mono"
                >
                  {{ row.original.normalized.operation.area }}.{{
                    row.original.normalized.operation.name
                  }}
                  <template v-if="row.original.normalized.operation.step">
                    · {{ row.original.normalized.operation.step }}
                  </template>
                  <template
                    v-if="
                      row.original.normalized.operation.durationMs !== undefined
                    "
                  >
                    · {{ row.original.normalized.operation.durationMs }} ms
                  </template>
                </p>
              </div>
            </template>
            <template #context-cell="{ row }">
              <div class="min-w-0 ds-stack-micro">
                <p class="ds-type-body ds-font-mono break-all">
                  <template v-if="row.original.normalized.request">
                    {{ row.original.normalized.request.method || "—" }}
                    {{
                      row.original.normalized.request.path ||
                      row.original.normalized.request.route ||
                      tx("Percorso non disponibile")
                    }}
                  </template>
                  <span v-else class="ds-text-muted">
                    {{ tx("Fuori richiesta HTTP") }}
                  </span>
                </p>
                <p
                  v-if="
                    row.original.normalized.external?.provider ||
                    row.original.normalized.database?.code
                  "
                  class="ds-type-metadata ds-text-muted ds-font-mono"
                >
                  {{
                    [
                      row.original.normalized.external?.provider,
                      row.original.normalized.external?.status
                        ? `HTTP ${row.original.normalized.external.status}`
                        : null,
                      row.original.normalized.database?.code
                        ? `SQLSTATE ${row.original.normalized.database.code}`
                        : null,
                      row.original.normalized.database?.table,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  }}
                </p>
                <p
                  v-if="firstAppFrame(row.original)"
                  class="ds-type-metadata ds-text-muted ds-font-mono break-all"
                >
                  {{ firstAppFrame(row.original) }}
                </p>
              </div>
            </template>
            <template #referenceId-cell="{ row }">
              <div class="min-w-0 ds-stack-micro">
                <span class="ds-type-metadata ds-text-muted">
                  {{
                    row.original.source === "interview"
                      ? tx("Intervista AI")
                      : tx("Server")
                  }}
                </span>
                <p class="ds-type-metadata ds-font-mono break-all">
                  {{
                    row.original.referenceId ||
                    row.original.normalized.correlationId ||
                    tx("Nessuno")
                  }}
                </p>
                <AppInlineLink
                  v-if="
                    row.original.referenceId ||
                    row.original.normalized.correlationId
                  "
                  tone="link"
                  @click="
                    applyCorrelationFilter(
                      (row.original.referenceId ||
                        row.original.normalized.correlationId)!,
                    )
                  "
                >
                  {{ tx("Filtra correlati") }}
                </AppInlineLink>
              </div>
            </template>
            <template #createdAt-cell="{ row }">{{
              formatDate(row.original.createdAt)
            }}</template>
            <template #actions-cell="{ row }">
              <UButton
                color="neutral"
                variant="outline"
                size="sm"
                @click="selectedDiagnostic = row.original"
              >
                {{ tx("Ispeziona") }}
              </UButton>
            </template>
          </AppDataTable>
          <AppTableFooter
            v-if="technical.data.value"
            :total="technical.data.value.total"
            :page="diagnosticPage"
            :page-size="diagnosticPageSize"
            :busy="technical.isFetching.value"
            @page="diagnosticPage = $event"
            @page-size="diagnosticPageSize = $event"
          />
          <MonitorDiagnosticDetailModal
            :entry="selectedDiagnostic"
            @close="selectedDiagnostic = null"
            @correlate="applyCorrelationFilter"
          />
        </template>
        <MonitorTabSettingsBar
          v-if="
            hydrationReady &&
            identity?.user?.isAdmin &&
            monitorSettings.settings.value
          "
          v-model:open="settingsModalOpen"
          :section="section"
          :title="currentSectionTitle"
          :icon="currentSectionIcon"
          :enabled="currentSectionEnabled"
          :retention-days="currentSectionRetention"
          :can-edit="canEditMonitorSettings"
          :saving="monitorSettings.isSaving.value"
          @save="saveCurrentSectionSettings"
        />
        <MonitorMetricsSection
          v-if="
            hydrationReady &&
            section === 'metrics' &&
            identity?.user?.isAdmin &&
            metricsEnabled
          "
          :data="metrics.data.value"
          :window="metricsWindow"
          :loading="metrics.isPending.value"
        />
      </div>
    </AppSection>
  </section>
</template>
