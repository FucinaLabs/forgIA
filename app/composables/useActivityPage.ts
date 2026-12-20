import type { ActivityPageQuery } from "#shared/schemas/pagination";

export function useActivityPage(
  scope: () => string,
  statuses: Ref<string[]>,
  search?: Ref<string>,
) {
  const page = ref(1);
  const pageSize = ref(20);
  const states = computed(
    () => [...statuses.value].sort().join(",") || undefined,
  );
  watch(
    [scope, states, pageSize, () => search?.value],
    () => {
      page.value = 1;
    },
    { flush: "sync" },
  );
  const filters = computed<ActivityPageQuery>(() => ({
    page: page.value,
    pageSize: pageSize.value,
    states: states.value,
  }));
  function clamp(total: number | undefined) {
    if (total !== undefined)
      page.value = Math.min(
        page.value,
        Math.max(1, Math.ceil(total / pageSize.value)),
      );
  }
  return { page, pageSize, filters, clamp };
}
