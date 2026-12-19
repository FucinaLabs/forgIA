import { useQuery } from "@tanstack/vue-query";
import type {
  AdminMetricsResponse,
  MetricsScope,
  MetricsWindow,
} from "#shared/types/metrics";

export function useAdminMetrics(
  enabled: Ref<boolean>,
  window: Ref<MetricsWindow>,
  scope: Ref<MetricsScope>,
  refreshMs: Ref<number> = ref(15000),
) {
  const request = useOrganizationFetch();
  const orgScope = useOrganizationScope();
  const { identity } = useIdentity();

  const query = useQuery(
    computed(() => ({
      queryKey: ["admin-metrics", orgScope, scope.value, window.value],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<AdminMetricsResponse>("/api/admin/metrics", {
          query: {
            window: window.value,
            scope: scope.value,
          },
          signal,
          retry: 0,
        }),
      enabled:
        enabled.value &&
        identity.value?.state === "authenticated" &&
        identity.value.user?.isAdmin === true,
      staleTime: 0,
      refetchInterval:
        enabled.value && refreshMs.value > 0 ? refreshMs.value : false,
    })),
  );

  return {
    ...query,
    data: computed(() =>
      !query.error.value && identity.value?.user?.isAdmin
        ? query.data.value
        : undefined,
    ),
  };
}
