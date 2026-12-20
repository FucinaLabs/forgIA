<script setup lang="ts">
import type { TableColumn } from "@nuxt/ui";
import type {
  ImplementationDetail,
  ImplementationSummary,
} from "#shared/schemas/implementations";
import { implementationStateSchema } from "#shared/schemas/implementations";
import { formatActionError } from "~/utils/errors";
import {
  implementationQueueLabel,
  implementationStatusMeta,
} from "~/utils/implementations";

const props = defineProps<{
  project: { id: string; state: string; capabilities: string[] };
}>();
const { tx } = useAppLocale();
const projectIdRef = computed(() => props.project.id);
const statuses = ref<ImplementationSummary["state"][]>([]);
const search = ref("");
const query = ref("");
const { page, pageSize, filters, clamp } = useActivityPage(
  () => props.project.id,
  statuses,
  query,
);
const listQuery = useImplementationsList(
  projectIdRef,
  computed(() => ({ ...filters.value, q: query.value })),
);
watch(() => listQuery.data.value?.total, clamp);

const selectedId = ref("");
const createOpen = ref(false);
const settingsOpen = ref(false);

const canManage = computed(
  () =>
    props.project.state === "active" &&
    props.project.capabilities.includes("project.update"),
);

const statusMeta = (state: ImplementationSummary["state"]) =>
  implementationStatusMeta(state, tx);

const statusOptions = computed(() =>
  implementationStateSchema.options.map((value) => ({
    value,
    label: statusMeta(value).label,
  })),
);
const columns = computed<TableColumn<ImplementationSummary>[]>(() => [
  { accessorKey: "ticketTitle", header: tx("Ticket") },
  { accessorKey: "branchName", header: tx("Branch") },
  { accessorKey: "state", header: tx("Stato") },
  { accessorKey: "cycleCount", header: tx("Cicli") },
  { accessorKey: "repositoryCount", header: tx("Repository") },
  { accessorKey: "actions", header: "" },
]);

function onCreated(item: ImplementationDetail) {
  selectedId.value = item.id;
}

defineExpose({
  openCreate: () => {
    createOpen.value = true;
  },
  openSettings: () => {
    settingsOpen.value = true;
  },
});
</script>

<template>
  <div class="flex flex-col ds-gap-section min-w-0">
    <ImplementationsDetail
      v-if="selectedId"
      :project-id="project.id"
      :implementation-id="selectedId"
      @back="selectedId = ''"
      @deleted="selectedId = ''"
    />
    <AppSection
      v-else
      :title="tx('Implementazioni multi-agente')"
      :description="
        tx(
          'Avvia implementazioni isolate da ticket esistenti su uno o più repository con supervisione multi-agente e conferma umana prima del push.',
        )
      "
    >
      <div v-if="canManage" class="flex flex-wrap ds-gap-compact ds-mb-field">
        <UButton icon="i-lucide-plus" @click="createOpen = true">
          {{ tx("Nuova implementazione") }}
        </UButton>
        <UButton
          color="neutral"
          variant="outline"
          icon="i-lucide-settings-2"
          @click="settingsOpen = true"
        >
          {{ tx("Impostazioni") }}
        </UButton>
      </div>
      <AppToolbar>
        <AppSelectMenu
          v-model="statuses"
          :filter-label="tx('Stato')"
          multiple
          :placeholder="tx('Tutti gli stati')"
          :items="statusOptions"
          :aria-label="tx('Stato')"
          class="w-full sm:w-fit sm:ds-max-w-filter"
        />
        <AppSearch v-model="search" @search="query = $event" />
      </AppToolbar>
      <UAlert
        v-if="listQuery.error.value"
        color="error"
        variant="soft"
        :title="formatActionError(listQuery.error.value)"
      />
      <p
        v-else-if="listQuery.isPending.value"
        role="status"
        class="ds-type-body ds-text-muted"
      >
        {{ tx("Caricamento implementazioni…") }}
      </p>
      <p
        v-else-if="!listQuery.data.value?.items.length"
        class="ds-type-body ds-text-muted"
      >
        {{
          query || statuses.length
            ? tx("Nessun risultato.")
            : tx("Nessuna implementazione avviata su questo progetto.")
        }}
      </p>
      <AppDataTable
        v-else
        :paginate="false"
        :search="false"
        :data="listQuery.data.value.items"
        :columns="columns"
      >
        <template #ticketTitle-cell="{ row }">
          <button
            type="button"
            class="ds-inline-link"
            @click="selectedId = row.original.id"
          >
            #{{ row.original.externalTicketId }} ·
            {{ row.original.ticketTitle }}
          </button>
        </template>
        <template #branchName-cell="{ row }">
          <span class="ds-type-metadata">{{ row.original.branchName }}</span>
        </template>
        <template #state-cell="{ row }">
          <AppStatusBadge
            :status="statusMeta(row.original.state).status"
            :icon="statusMeta(row.original.state).icon"
          >
            {{ statusMeta(row.original.state).label }}
            <template
              v-if="
                row.original.state === 'queued' &&
                row.original.activeJob?.queuePosition
              "
            >
              ·
              {{
                implementationQueueLabel(
                  row.original.activeJob.queuePosition,
                  tx,
                )
              }}
            </template>
          </AppStatusBadge>
          <p
            v-if="row.original.currentPhase === 'prepare'"
            class="ds-type-metadata ds-text-muted"
          >
            {{
              row.original.state === "running"
                ? tx("Repository clonati {count} di {total}", {
                    count: row.original.preparedRepositories,
                    total: row.original.repositoryCount,
                  })
                : tx("Preparazione")
            }}
          </p>
        </template>
        <template #cycleCount-cell="{ row }">
          {{ row.original.cycleCount }}/{{ row.original.maxReviewCycles }}
        </template>
        <template #repositoryCount-cell="{ row }">
          {{ row.original.pushedRepoCount }}/{{ row.original.repositoryCount }}
        </template>
        <template #actions-cell="{ row }">
          <UButton
            size="sm"
            variant="ghost"
            icon="i-lucide-arrow-right"
            @click="selectedId = row.original.id"
          >
            {{ tx("Apri") }}
          </UButton>
        </template>
      </AppDataTable>
      <AppTableFooter
        v-if="listQuery.data.value && !listQuery.error.value"
        :total="listQuery.data.value.total"
        :page="page"
        :page-size="pageSize"
        :busy="listQuery.isFetching.value"
        @page="page = $event"
        @page-size="pageSize = $event"
      />
    </AppSection>

    <ImplementationsCreateModal
      v-model:open="createOpen"
      :project-id="project.id"
      @created="onCreated"
    />
    <ImplementationsSettingsModal
      v-model:open="settingsOpen"
      :project-id="project.id"
    />
  </div>
</template>
