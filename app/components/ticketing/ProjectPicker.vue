<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import type { ExternalTicketProjects } from "#shared/schemas/ticketing";
import { formatActionError } from "~/utils/errors";
import {
  ticketingLabels,
  type TicketingProviderId,
} from "#shared/ticketing/providers";
const props = defineProps<{
  systemId: string;
  enabled: boolean;
  provider?: TicketingProviderId;
}>();
const labels = computed(() => ticketingLabels[props.provider ?? "redmine"]);
const selected = defineModel<string>({ required: true });
const { tx } = useAppLocale();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const search = ref("");
const { value: q } = useDebouncedValue(search);
const page = ref(1);
watch(q, () => {
  page.value = 1;
});
const known = ref<{ label: string; value: string }[]>([]);
watch(
  () => props.systemId,
  () => {
    search.value = "";
    known.value = [];
    selected.value = "";
    page.value = 1;
  },
);
const query = useQuery(
  computed(() => {
    const systemId = props.systemId,
      search = q.value,
      currentPage = page.value;
    return {
      queryKey: [
        "ticketing",
        scope,
        "external-projects",
        systemId,
        search,
        currentPage,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<ExternalTicketProjects>(`/api/ticketing/systems/${systemId}`, {
          method: "POST",
          body: { action: "projects", q: search, page: currentPage },
          signal,
          retry: 0,
        }),
      enabled: !!systemId && props.enabled,
    };
  }),
);
watch(
  query.data,
  (data) => {
    if (!data) return;
    const items = data.items.map((item) => ({
      label: item.name,
      value: item.id,
    }));
    const retained = known.value.filter(
      (item) => item.value === selected.value || page.value > 1,
    );
    known.value = [
      ...retained,
      ...items.filter(
        (item) => !retained.some((old) => old.value === item.value),
      ),
    ];
  },
  { immediate: true },
);
</script>
<template>
  <div class="ds-stack-related">
    <AppSelectMenu
      v-model="selected"
      v-model:search-term="search"
      :items="known"
      value-key="value"
      label-key="label"
      :ignore-filter="true"
      :loading="query.isFetching.value"
      :disabled="!enabled"
      :search-options="{
        placeholder: tx(labels.search),
        maxlength: 160,
      }"
      :placeholder="tx(labels.select)"
      :aria-label="tx(labels.project)"
      class="w-full"
      ><template #content-bottom
        ><UButton
          v-if="
            query.data.value &&
            (query.data.value.hasMore ??
              page * 20 < (query.data.value.total ?? 0))
          "
          variant="ghost"
          color="neutral"
          class="w-full"
          :loading="query.isFetching.value"
          @click.stop="page++"
          >{{ tx("Altri progetti") }}</UButton
        ></template
      ></AppSelectMenu
    ><AppNotice
      color="error"
      :description="
        query.error.value ? formatActionError(query.error.value) : ''
      "
    />
  </div>
</template>
