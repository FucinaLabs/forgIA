import { useQuery } from "@tanstack/vue-query";
import type { DiagnosticsPage } from "#shared/types/diagnostics";

export function useDiagnostics(
  enabled: Ref<boolean>,
  page: Ref<number>,
  pageSize: Ref<number>,
  search: Ref<string>,
) {
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const { identity } = useIdentity();
  const query = useQuery(
    computed(() => ({
      queryKey: [
        "diagnostics",
        scope,
        page.value,
        pageSize.value,
        search.value,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<DiagnosticsPage>("/api/admin/diagnostics", {
          query: {
            page: page.value,
            pageSize: pageSize.value,
            q: search.value,
          },
          signal,
          retry: 0,
        }),
      enabled:
        enabled.value &&
        identity.value?.state === "authenticated" &&
        identity.value.user?.isAdmin === true,
      staleTime: 0,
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
