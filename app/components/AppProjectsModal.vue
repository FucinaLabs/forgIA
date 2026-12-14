<script setup lang="ts">
import type { ProjectListInput } from "#shared/types/projects";

const props = defineProps<{ clientId?: string; ticketingSystemId?: string }>();
const { tx } = useAppLocale();
const { projectLink } = useProjectNavigation();
const filters = ref<ProjectListInput>({
  clientId: props.clientId,
  ticketingSystemId: props.ticketingSystemId,
  state: "all",
  q: "",
  page: 1,
});
const search = ref("");
const { data, error, isFetching, refetch } = useProjects(filters);
const columns = computed(() => [
  { accessorKey: "name", header: tx("Nome") },
  { accessorKey: "state", header: tx("Stato") },
]);
</script>

<template>
  <div class="min-w-0 ds-stack-section">
    <AppSearch
      v-model="search"
      align="start"
      class="w-full sm:!w-full"
      :aria-label="tx('Cerca progetti')"
      :placeholder="tx('Cerca nella tabella')"
      :maxlength="160"
      @search="filters = { ...filters, q: $event.trim(), page: 1 }"
    />
    <AppNotice
      v-if="error"
      :trigger="error"
      color="error"
      :title="tx('Impossibile caricare i progetti.')"
      :actions="[
        { label: tx('Riprova caricamento'), onClick: () => refetch() },
      ]"
    />
    <AppDataTable
      :data="data?.items || []"
      :columns="columns"
      :loading="isFetching"
      :caption="tx('Elenco progetti')"
      :search="false"
      :paginate="false"
    >
      <template #state-cell="{ row }">{{
        row.original.state === "trash"
          ? tx("Nel cestino")
          : row.original.state === "archived"
            ? tx("Archiviato")
            : tx("Attivo")
      }}</template>
      <template #name-cell="{ row }">
        <NuxtLink
          :to="projectLink(row.original.id, '', !!clientId)"
          class="ds-link ds-font-medium ds-text-primary"
        >
          {{ row.original.name }}
        </NuxtLink>
      </template>
    </AppDataTable>
    <AppTableFooter
      v-if="data"
      :total="data.total"
      :page="filters.page"
      :page-size="filters.pageSize || 20"
      :busy="isFetching"
      @page="filters = { ...filters, page: $event }"
      @page-size="filters = { ...filters, pageSize: $event, page: 1 }"
    />
  </div>
</template>
