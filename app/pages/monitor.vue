<script setup lang="ts">
const { tx } = useAppLocale();
import { auditCapabilityLabel } from "~/utils/audit";
import { useDiagnostics } from "~/composables/useDiagnostics";
const { identity } = useIdentity();
useHead({
  get title() {
    return tx("Monitor · ForgIA");
  },
});
const section = ref("logs");
const scope = ref<"company" | "installation">("company");
const page = ref(1);
const pageSize = ref(50);
watch(pageSize, () => {
  page.value = 1;
});
const filters = ref<Record<string, string>>({});
const search = ref("");
const diagnosticSearch = ref("");
const diagnosticPage = ref(1);
const diagnosticPageSize = ref(50);
watch([section, diagnosticPageSize, diagnosticSearch], () => {
  diagnosticPage.value = 1;
});
watch(
  filters,
  () => {
    page.value = 1;
  },
  { deep: true },
);
import { actionLabels } from "#shared/audit/actions";
const columns = computed(() => [
  { accessorKey: "action", header: tx("Azione") },
  { accessorKey: "actor", header: tx("Autore") },
  { accessorKey: "target", header: tx("Destinatario") },
  { accessorKey: "createdAt", header: tx("Data (UTC)") },
]);
const { formatDate } = useAppLocale();
watch(scope, () => {
  page.value = 1;
});
const { data, error, isPending, isFetching, isPlaceholderData, refetch } =
  useAuditLog(scope, page, filters, pageSize);
const technical = useDiagnostics(
  computed(() => section.value === "technical"),
  diagnosticPage,
  diagnosticPageSize,
  diagnosticSearch,
);
const diagnosticColumns = computed(() => [
  { accessorKey: "createdAt", header: tx("Data (UTC)") },
  { accessorKey: "source", header: tx("Origine") },
  { accessorKey: "referenceId", header: tx("Codice di riferimento") },
  { accessorKey: "event", header: tx("Evento") },
  { accessorKey: "details", header: tx("Dettagli") },
]);
const scopes = computed(() => [
  { label: tx("Azienda selezionata"), value: "company" },
  ...(identity.value?.user?.isInstallationAdmin
    ? [{ label: tx("Installazione"), value: "installation" }]
    : []),
]);
</script>
<template>
  <section>
    <AppPageHeading :title="tx('Monitor')">
      <UButton
        :loading="
          section === 'technical' ? technical.isFetching.value : isFetching
        "
        @click="section === 'technical' ? technical.refetch() : refetch()"
        >{{ tx("Aggiorna log")
        }}<template #leading>
          <UIcon
            :name="
              (
                section === 'technical'
                  ? technical.isFetching.value
                  : isFetching
              )
                ? 'i-lucide-loader-circle'
                : 'i-lucide-refresh-cw'
            "
            class="ds-size-icon"
            :class="
              (
                section === 'technical'
                  ? technical.isFetching.value
                  : isFetching
              )
                ? 'motion-safe:animate-spin'
                : ''
            "
            aria-hidden="true"
          /> </template
      ></UButton>
    </AppPageHeading>
    <AppSection class="ds-stack-section">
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
      <p v-if="section === 'logs' && isPending" role="status">
        {{ tx("Caricamento…") }}
      </p>
      <div
        class="min-w-0 ds-stack-section"
        :aria-busy="
          section === 'technical' ? technical.isFetching.value : isFetching
        "
      >
        <AppToolbar>
          <UTabs
            v-model="section"
            :content="false"
            :items="[
              {
                label: tx('Audit'),
                value: 'logs',
                icon: 'i-lucide-scroll-text',
                badge: !error && !isPlaceholderData ? data?.total : undefined,
              },
              ...(identity?.user?.isInstallationAdmin
                ? [
                    {
                      label: tx('Log tecnici'),
                      value: 'technical',
                      icon: 'i-lucide-terminal',
                    },
                  ]
                : []),
            ]"
            :aria-label="tx('Sezioni di Monitor')"
          />
          <AppSelectMenu
            v-if="section === 'logs'"
            v-model="scope"
            :filter-label="tx('Ambito')"
            :items="scopes"
            :aria-label="tx('Ambito del registro')"
            class="w-full sm:ds-w-picker"
          />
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
            v-else
            class="sm:ml-auto"
            v-model="search"
            @search="diagnosticSearch = $event"
            :aria-label="tx('Cerca nel registro')"
            :placeholder="tx('Cerca nel registro')"
            :maxlength="160"
          />
        </AppToolbar>
        <AppDataTable
          v-if="section === 'logs'"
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
          v-if="section === 'logs' && data"
          :total="data.total"
          :page="page"
          :page-size="pageSize"
          :busy="isFetching"
          @page="page = $event"
          @page-size="pageSize = $event"
        />
        <template
          v-if="section === 'technical' && identity?.user?.isInstallationAdmin"
        >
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
            <template #createdAt-cell="{ row }">{{
              formatDate(row.original.createdAt)
            }}</template>
            <template #details-cell="{ row }">
              <div class="ds-markdown">
                <code>{{ JSON.stringify(row.original.details) }}</code>
              </div>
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
        </template>
      </div>
    </AppSection>
  </section>
</template>
