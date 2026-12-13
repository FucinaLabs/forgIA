<script setup lang="ts">
const { tx } = useAppLocale();
import { auditCapabilityLabel } from "~/utils/audit";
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
        color="neutral"
        variant="outline"
        :loading="isFetching"
        @click="refetch()"
        >{{ tx("Aggiorna log")
        }}<template #leading>
          <UIcon
            :name="
              isFetching ? 'i-lucide-loader-circle' : 'i-lucide-refresh-cw'
            "
            class="ds-size-icon"
            :class="isFetching ? 'motion-safe:animate-spin' : ''"
            aria-hidden="true"
          /> </template
      ></UButton>
    </AppPageHeading>
    <AppSection class="ds-stack-section">
      <AppNotice
        v-if="error"
        :trigger="error"
        color="error"
        :title="tx('Impossibile caricare il registro.')"
        :actions="[
          { label: tx('Riprova caricamento'), onClick: () => refetch() },
        ]"
      />
      <p v-else-if="isPending" role="status">{{ tx("Caricamento…") }}</p>
      <div class="min-w-0 ds-stack-section" :aria-busy="isFetching">
        <AppToolbar>
          <UTabs
            v-model="section"
            :content="false"
            :items="[
              {
                label: tx('Log'),
                value: 'logs',
                icon: 'i-lucide-scroll-text',
                badge: !error && !isPlaceholderData ? data?.total : undefined,
              },
            ]"
            :aria-label="tx('Sezioni di Monitor')"
          />
          <AppSelect
            v-model="scope"
            :filter-label="tx('Ambito')"
            :items="scopes"
            :aria-label="tx('Ambito del registro')"
            class="w-full sm:ds-w-picker"
          />
          <AppSearch
            class="sm:ml-auto"
            v-model="search"
            @search="filters = { ...filters, q: $event }"
            :aria-label="tx('Cerca nel registro')"
            :placeholder="tx('Cerca nel registro')"
            :maxlength="160"
          />
        </AppToolbar>
        <AppDataTable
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
          v-if="data"
          :total="data.total"
          :page="page"
          :page-size="pageSize"
          :busy="isFetching"
          @page="page = $event"
          @page-size="pageSize = $event"
        />
      </div>
    </AppSection>
  </section>
</template>
