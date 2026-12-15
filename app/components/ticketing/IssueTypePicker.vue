<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{
  systemId: string;
  externalProject: string;
  enabled: boolean;
}>();
const selected = defineModel<string>({ required: true });
const { tx } = useAppLocale(),
  request = useOrganizationFetch(),
  scope = useOrganizationScope();
watch(
  () => [props.systemId, props.externalProject],
  () => {
    selected.value = "";
  },
);
const query = useQuery(
  computed(() => {
    const systemId = props.systemId,
      externalProject = props.externalProject;
    return {
      queryKey: ["ticketing", scope, "issue-types", systemId, externalProject],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<{ items: { id: string; name: string }[] }>(
          `/api/ticketing/systems/${systemId}`,
          {
            method: "POST",
            body: { action: "issue-types", externalProject },
            signal,
            retry: 0,
          },
        ),
      enabled: props.enabled && !!systemId && !!externalProject,
    };
  }),
);
</script>
<template>
  <div class="ds-stack-related">
    <AppSelectMenu
      v-model="selected"
      :items="query.data.value?.items ?? []"
      value-key="id"
      label-key="name"
      :loading="query.isFetching.value"
      :disabled="!enabled || !externalProject"
      :placeholder="tx('Seleziona tipo di issue')"
      :aria-label="tx('Tipo di issue Jira')"
      class="w-full"
    />
    <AppNotice
      color="error"
      :description="
        query.error.value ? formatActionError(query.error.value) : ''
      "
    />
  </div>
</template>
