<script setup lang="ts" generic="T extends object">
import type { TableColumn } from "@nuxt/ui";
const { designUi } = useDesignSystem();
defineOptions({ inheritAttrs: false });
const props = withDefaults(
  defineProps<{
    data: T[];
    columns: TableColumn<T>[];
    search?: boolean;
    searchAlign?: "start" | "end";
    caption?: string;
    searchQuery?: string;
    paginate?: boolean;
    loading?: boolean;
    fixed?: boolean;
  }>(),
  { search: true, searchAlign: "end", paginate: true, loading: false },
);
const { tx } = useAppLocale();
const hydrationReady = useHydrationReady();
const page = ref(1);
const pageSize = ref(20);
const query = ref("");
const delayedQuery = ref("");
const effectiveQuery = computed(() =>
  (props.searchQuery ?? delayedQuery.value).trim().toLocaleLowerCase(),
);
const searchKeys = computed(() =>
  props.columns.flatMap((column) => {
    const key =
      "accessorKey" in column ? String(column.accessorKey) : column.id;
    return key && key !== "actions" ? [key] : [];
  }),
);
function text(row: T, key: string) {
  const definition = props.columns.find(
    (column) =>
      ("accessorKey" in column ? String(column.accessorKey) : column.id) ===
      key,
  );
  const value =
    definition && "accessorFn" in definition && definition.accessorFn
      ? definition.accessorFn(row, 0)
      : key
          .split(".")
          .reduce<unknown>(
            (value, part) =>
              value && typeof value === "object"
                ? (value as Record<string, unknown>)[part]
                : undefined,
            row,
          );
  return typeof value === "boolean"
    ? value
      ? tx("Sì")
      : tx("No")
    : String(value ?? "");
}
const filtered = computed(() =>
  props.data.filter(
    (row) =>
      !effectiveQuery.value ||
      searchKeys.value.some((key) =>
        text(row, key).toLocaleLowerCase().includes(effectiveQuery.value),
      ),
  ),
);
watch([effectiveQuery, pageSize], () => {
  page.value = 1;
});
watch(
  () => filtered.value.length,
  (total) => {
    page.value = Math.min(
      page.value,
      Math.max(1, Math.ceil(total / pageSize.value)),
    );
  },
);
const visibleRows = computed(() =>
  props.paginate === false
    ? filtered.value
    : filtered.value.slice(
        (page.value - 1) * pageSize.value,
        page.value * pageSize.value,
      ),
);
</script>
<template>
  <div class="min-w-0 max-w-full ds-stack-section" :class="$attrs.class">
    <AppToolbar v-if="search !== false || $slots.filters">
      <slot name="filters" />
      <AppSearch
        v-if="search !== false"
        :align="searchAlign"
        @search="delayedQuery = $event"
        v-model="query"
        type="search"
        icon="i-lucide-search"
        :aria-label="tx('Cerca nella tabella')"
        :placeholder="tx('Cerca nella tabella')"
      />
    </AppToolbar>
    <UTable
      v-bind="{ ...$attrs, class: undefined }"
      :data="visibleRows"
      :loading="hydrationReady && loading"
      :columns="columns"
      :caption="caption || String($attrs['aria-label'] || tx('Elenco'))"
      class="ds-table w-full"
      :ui="fixed ? designUi.tableFixed : designUi.table"
    >
      <template
        v-for="(_, name) in Object.fromEntries(
          Object.entries($slots).filter(([name]) => name !== 'filters'),
        )"
        #[name]="slotProps"
        ><slot :name="name" v-bind="slotProps"
      /></template>
    </UTable>
    <AppTableFooter
      v-if="paginate !== false"
      :total="filtered.length"
      :page="page"
      :page-size="pageSize"
      @page="page = $event"
      @page-size="pageSize = $event"
    />
  </div>
</template>
