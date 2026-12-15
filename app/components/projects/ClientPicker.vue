<script setup lang="ts">
import { formatActionError } from "~/utils/errors";
const { tx } = useAppLocale();
const props = defineProps<{ initialOption?: { id: string; name: string } }>();
const selected = defineModel<string>({ required: true });
const { data, input, isFetching, error } = useProjectSearch("clients");
const search = ref("");
const { value: appliedSearch } = useDebouncedValue(search);
watch(appliedSearch, (q) => {
  input.value = { q: q.trim(), page: 1 };
});
const known = ref<{ label: string; value: string }[]>(
  props.initialOption
    ? [{ label: props.initialOption.name, value: props.initialOption.id }]
    : [],
);
watch(
  data,
  (result) => {
    if (!result) return;
    const values = result.items.map((item) => ({
      label: item.name,
      value: item.id,
    }));
    const retained = known.value.filter(
      (item) => item.value === selected.value || input.value.page > 1,
    );
    known.value = [
      ...retained,
      ...values.filter(
        (item) => !retained.some((old) => old.value === item.value),
      ),
    ];
  },
  { immediate: true },
);
const items = computed(() =>
  error.value
    ? []
    : known.value.filter(
        (item) =>
          item.value === selected.value ||
          !appliedSearch.value.trim() ||
          item.label
            .toLocaleLowerCase()
            .includes(appliedSearch.value.trim().toLocaleLowerCase()),
      ),
);
</script>
<template>
  <div class="ds-stack-compact">
    <AppSelectMenu
      v-model="selected"
      v-model:search-term="search"
      :items="items"
      value-key="value"
      :ignore-filter="true"
      :loading="isFetching"
      :search-options="{ placeholder: tx('Cerca cliente'), maxlength: 160 }"
      :placeholder="tx('Seleziona cliente')"
      :aria-label="tx('Cliente')"
      class="w-full"
    >
      <template #content-bottom>
        <UButton
          v-if="data && data.items.length === data.pageSize"
          color="neutral"
          variant="ghost"
          class="w-full"
          :loading="isFetching"
          @click.stop="input = { ...input, page: input.page + 1 }"
          >{{ tx("Altri clienti") }}</UButton
        >
      </template>
    </AppSelectMenu>
    <p
      v-if="data && !data.items.length && !isFetching"
      class="ds-type-body ds-text-muted"
    >
      {{ tx("Nessun cliente disponibile con il permesso Creare progetti.") }}
    </p>
    <AppNotice
      color="error"
      :description="error ? formatActionError(error) : ''"
    />
  </div>
</template>
