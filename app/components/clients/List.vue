<script setup lang="ts">
const { tx } = useAppLocale();
import type { ClientFields, ClientListInput } from "#shared/types/clients";
import { formatActionError } from "~/utils/errors";
import {
  readEnumParam,
  readIntParam,
  readPageSizeParam,
  readStringParam,
} from "~/utils/url-filters";

const route = useRoute();
const router = useRouter();
const initialQ = readStringParam(route.query, "q");
const filters = ref<ClientListInput>({
  state: readEnumParam(route.query, "state", ["active", "trash"], "active"),
  q: initialQ,
  page: readIntParam(route.query, "page", 1),
  pageSize: readPageSizeParam(route.query, "pageSize", 20),
});
const search = ref(initialQ);
const stateCounts = useResourceStateCounts(
  "clients",
  computed(() => ({ q: filters.value.q || "" })),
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
  useClients(filters);
const creating = ref(false);
const selectedClient = ref<{ id: string; name: string } | null>(null);
const createdId = ref("");
const savingLogo = ref(false);
const logoError = ref("");
const request = useOrganizationFetch();
const { $queryClient } = useNuxtApp();
const scope = useOrganizationScope();
function cancelCreate() {
  creating.value = false;
  if (createdId.value) void router.push(`/clients/${createdId.value}`);
}
function setState(value: string | number) {
  filters.value = {
    ...filters.value,
    state: value === "trash" ? "trash" : "active",
    page: 1,
  };
}
function applySearch(value: string) {
  filters.value = { ...filters.value, q: value.trim(), page: 1 };
}
async function save(input: ClientFields, logo?: File | null) {
  if (savingLogo.value) return;
  logoError.value = "";
  savingLogo.value = true;
  try {
    if (!createdId.value)
      createdId.value = (await create.mutateAsync(input)).id;
    if (logo) {
      const current = await request<{ revision: number }>(
        `/api/clients/${createdId.value}`,
        { retry: 0 },
      );
      await request(`/api/clients/${createdId.value}/photo`, {
        method: "PUT",
        query: { revision: current.revision },
        body: logo,
        headers: { "content-type": logo.type },
        retry: 0,
      });
      await $queryClient.invalidateQueries({ queryKey: ["clients", scope] });
    }
    creating.value = false;
    await router.push(`/clients/${createdId.value}`);
  } catch (error) {
    logoError.value = formatActionError(error);
  } finally {
    savingLogo.value = false;
  }
}
</script>

<template>
  <div :aria-busy="isFetching" class="min-w-0 ds-stack-section">
    <ClientOnly
      ><Teleport to="#section-actions"
        ><AppFormActions>
          <UButton
            v-if="data?.canCreate"
            icon="i-lucide-plus"
            @click="
              createdId = '';
              logoError = '';
              create.reset();
              creating = true;
            "
          >
            {{ tx("Nuovo cliente") }}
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
            { label: tx('Cestino'), value: 'trash', badge: stateCounts.trash },
          ]"
          :aria-label="tx('Stato dei clienti')"
          @update:model-value="setState"
        />
        <div
          class="flex w-full min-w-0 items-center ds-gap-related sm:ml-auto sm:w-auto"
        >
          <AppSearch
            align="start"
            v-model="search"
            @search="applySearch($event)"
            :aria-label="tx('Cerca clienti')"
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
        :title="tx('Impossibile caricare i clienti.')"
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
        {{ tx("Caricamento dei clienti…") }}
      </p>
      <AppResourceTable
        :view="view"
        :data="data?.items || []"
        kind="clients"
        :loading="isFetching"
        show-project-count
        :allow-favorite="filters.state !== 'trash'"
        @projects="selectedClient = { id: $event.id, name: $event.name }"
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
      size="sm"
      :open="!!selectedClient"
      :title="tx('Progetti')"
      :description="selectedClient?.name"
      @update:open="!$event && (selectedClient = null)"
    >
      <template #body>
        <AppProjectsModal
          v-if="selectedClient"
          :client-id="selectedClient.id"
        />
      </template>
    </AppModal>
    <AppModal
      v-model:open="creating"
      :title="tx('Nuovo cliente')"
      :busy="create.isPending.value || savingLogo"
    >
      <template #body>
        <ClientsForm
          :busy="create.isPending.value || savingLogo"
          :fields-locked="!!createdId"
          :error="
            logoError ||
            (create.error.value ? formatActionError(create.error.value) : '')
          "
          :submit-label="tx('Crea cliente')"
          @save="save"
          @cancel="cancelCreate"
        />
      </template>
    </AppModal>
  </div>
</template>
