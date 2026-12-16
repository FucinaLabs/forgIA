<script setup lang="ts">
const { tx } = useAppLocale();
import type {
  ProjectCreateInput,
  ProjectListInput,
} from "#shared/types/projects";
import { formatActionError } from "~/utils/errors";
import {
  readEnumParam,
  readIntParam,
  readPageSizeParam,
  readStringParam,
} from "~/utils/url-filters";

const props = withDefaults(
  defineProps<{
    clientId?: string;
    clientName?: string;
    showCreate?: boolean;
  }>(),
  { showCreate: true },
);
const route = useRoute();
const router = useRouter();
const hydrationReady = useHydrationReady();
const { projectLink } = useProjectNavigation();
const initialQ = readStringParam(route.query, "q");
const filters = ref<ProjectListInput>({
  state: readEnumParam(
    route.query,
    "state",
    ["active", "archived", "trash"],
    "active",
  ),
  q: initialQ,
  page: readIntParam(route.query, "page", 1),
  pageSize: readPageSizeParam(route.query, "pageSize", 20),
  clientId: props.clientId,
});
const search = ref(initialQ);
const stateCounts = useResourceStateCounts(
  "projects",
  computed(() => ({
    q: filters.value.q || "",
    clientId: filters.value.clientId,
  })),
);
const view = ref<"table" | "cards">(
  readEnumParam(route.query, "view", ["table", "cards"], "table"),
);
const { syncToUrl } = useUrlQuerySync(() => ({
  state: filters.value.state === "active" ? undefined : filters.value.state,
  q: filters.value.q?.trim() || undefined,
  page: (filters.value.page || 1) === 1 ? undefined : filters.value.page,
  pageSize:
    (filters.value.pageSize || 20) === 20 ? undefined : filters.value.pageSize,
  view: view.value === "table" ? undefined : view.value,
}));
watch(
  [filters, view],
  () => {
    syncToUrl();
  },
  { deep: true },
);
const { data, error, isPending, isFetching, refetch, create } =
  useProjects(filters);
const creating = ref(false);
function openCreate() {
  create.reset();
  creating.value = true;
}
defineExpose({ openCreate });
function setState(value: string | number) {
  filters.value = {
    ...filters.value,
    state:
      value === "trash"
        ? "trash"
        : value === "archived"
          ? "archived"
          : "active",
    page: 1,
  };
}
function applySearch(value: string) {
  filters.value = { ...filters.value, q: value.trim(), page: 1 };
}
async function save(input: ProjectCreateInput) {
  try {
    const result = await create.mutateAsync(input);
    creating.value = false;
    await router.push(projectLink(result.id, "", !!props.clientId));
  } catch {
    /* The editor displays the command error. */
  }
}
</script>

<template>
  <div
    :aria-busy="hydrationReady && isFetching"
    class="min-w-0 ds-stack-section"
  >
    <ClientOnly
      ><Teleport to="#section-actions"
        ><AppFormActions v-if="data?.canCreate && showCreate">
          <UButton icon="i-lucide-plus" @click="openCreate">
            {{ tx("Nuovo progetto") }}
          </UButton></AppFormActions
        ></Teleport
      ></ClientOnly
    >
    <AppSection variant="framed" class="ds-stack-section">
      <AppToolbar role="search">
        <UTabs
          :model-value="filters.state"
          :content="false"
          :items="[
            {
              get label() {
                return tx('Attivi');
              },
              value: 'active',
              badge: stateCounts.active,
            },
            {
              get label() {
                return tx('Archiviati');
              },
              value: 'archived',
              badge: stateCounts.archived,
            },
            { label: tx('Cestino'), value: 'trash', badge: stateCounts.trash },
          ]"
          :aria-label="tx('Stato dei progetti')"
          @update:model-value="setState"
        />
        <div
          class="flex w-full min-w-0 items-center ds-gap-related sm:ml-auto sm:w-auto"
        >
          <AppSearch
            align="start"
            v-model="search"
            @search="applySearch($event)"
            :aria-label="tx('Cerca progetti')"
            :placeholder="tx('Cerca nella tabella')"
            :maxlength="160"
          />
        </div>
        <UButton
          type="button"
          color="neutral"
          variant="outline"
          :icon="view === 'table' ? 'i-lucide-layout-grid' : 'i-lucide-list'"
          :aria-label="
            view === 'table' ? tx('Mostra a schede') : tx('Mostra tabella')
          "
          @click="view = view === 'table' ? 'cards' : 'table'"
        />
      </AppToolbar>
      <AppNotice
        v-if="error"
        :trigger="error"
        :title="tx('Impossibile caricare i progetti.')"
        color="error"
        :actions="[
          { label: tx('Riprova caricamento'), onClick: () => refetch() },
        ]"
      />
      <p
        v-if="isPending && !data"
        role="status"
        class="ds-type-body ds-text-muted"
      >
        {{ tx("Caricamento dei progetti…") }}
      </p>
      <AppResourceTable
        :view="view"
        :data="data?.items || []"
        kind="projects"
        :project-from-client="!!clientId"
        :loading="isFetching"
        :allow-favorite="filters.state !== 'trash'"
      />
      <AppTableFooter
        v-if="data"
        :total="data.total"
        :page="filters.page"
        :page-size="filters.pageSize || 20"
        :busy="isFetching"
        @page="filters = { ...filters, page: $event }"
        @page-size="filters = { ...filters, pageSize: $event, page: 1 }"
      />
    </AppSection>
    <AppModal
      v-model:open="creating"
      :title="tx('Nuovo progetto')"
      :busy="create.isPending.value"
    >
      <template #body>
        <ProjectsForm
          :busy="create.isPending.value"
          :error="
            create.error.value ? formatActionError(create.error.value) : ''
          "
          :client-id="clientId"
          :client-name="clientName"
          @create="save"
          @cancel="creating = false"
        />
      </template>
    </AppModal>
  </div>
</template>
