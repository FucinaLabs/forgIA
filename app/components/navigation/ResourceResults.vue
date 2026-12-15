<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { clientListOptions } from "~/queries/clients";
import { projectListOptions } from "~/queries/projects";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{ kind: "client" | "project"; clientId?: string }>();
const emit = defineEmits<{ select: [] }>();
const { tx } = useAppLocale();
const route = useRoute();
const { fromClient, projectLink } = useProjectNavigation();
const scope = useOrganizationScope(),
  request = useOrganizationFetch();
const search = ref(""),
  state = ref<"active" | "archived" | "trash">("active"),
  page = ref(1);
const appliedSearch = ref("");
watch(appliedSearch, () => {
  page.value = 1;
});
// The picker kind is fixed for this mounted panel; reuse each resource's canonical cache.
const query =
  props.kind === "client"
    ? useQuery(
        computed(() =>
          clientListOptions(
            scope,
            {
              state: state.value === "trash" ? "trash" : "active",
              q: appliedSearch.value,
              page: page.value,
            },
            request,
          ),
        ),
      )
    : useQuery(
        computed(() =>
          projectListOptions(
            scope,
            {
              state: state.value,
              q: appliedSearch.value,
              page: page.value,
              clientId: props.clientId,
            },
            request,
          ),
        ),
      );
watch(state, () => {
  page.value = 1;
});
const states = computed(() => [
  { label: tx("Attivi"), value: "active" },
  ...(props.kind === "project"
    ? [{ label: tx("Archiviati"), value: "archived" }]
    : []),
  { label: tx("Cestino"), value: "trash" },
]);
</script>
<template>
  <div class="ds-w-popover ds-viewport-width ds-stack-compact ds-p-compact">
    <AppSearch
      v-model="search"
      :aria-label="tx('Cerca per nome')"
      :placeholder="tx('Cerca per nome')"
      @search="appliedSearch = $event"
    />
    <AppSelectMenu
      v-model="state"
      :filter-label="tx('Stato')"
      :items="states"
      :aria-label="tx('Stato')"
      class="w-full"
    />
    <AppNotice
      color="error"
      :description="
        query.error.value ? formatActionError(query.error.value) : undefined
      "
    />
    <p
      v-if="query.isPending.value"
      role="status"
      class="ds-type-body ds-text-muted"
    >
      {{ tx("Caricamento…") }}
    </p>
    <ul v-else-if="!query.error.value" class="ds-max-h-filter overflow-y-auto">
      <li v-for="item in query.data.value?.items || []" :key="item.id">
        <UButton
          :to="
            kind === 'client'
              ? `/clienti/${item.id}`
              : projectLink(
                  item.id,
                  '',
                  route.path.startsWith('/clienti/') || fromClient,
                )
          "
          variant="ghost"
          color="neutral"
          class="ds-min-h-control w-full justify-start text-left whitespace-normal break-words"
          @click="emit('select')"
          >{{ item.name }}</UButton
        >
      </li>
      <li
        v-if="!query.data.value?.items.length"
        class="ds-p-related ds-type-body ds-text-muted"
      >
        {{ tx("Nessun risultato.") }}
      </li>
    </ul>
    <div
      class="flex items-center justify-between ds-gap-related ds-divider-top ds-border ds-pt-compact"
    >
      <UButton
        icon="i-lucide-chevron-left"
        :aria-label="tx('Pagina precedente')"
        color="neutral"
        variant="ghost"
        :disabled="page <= 1 || query.isFetching.value"
        @click="page--"
      />
      <span class="ds-type-metadata ds-text-muted">{{
        tx("Pagina {value0}", { value0: page })
      }}</span>
      <UButton
        icon="i-lucide-chevron-right"
        :aria-label="tx('Pagina successiva')"
        color="neutral"
        variant="ghost"
        :disabled="
          !query.data.value ||
          page * query.data.value.pageSize >= query.data.value.total ||
          query.isFetching.value
        "
        @click="page++"
      />
    </div>
  </div>
</template>
