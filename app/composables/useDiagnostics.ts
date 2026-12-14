import { useQuery } from "@tanstack/vue-query";
import type { DiagnosticsPage } from "#shared/types/diagnostics";

export function useDiagnostics(
  enabled: Ref<boolean>,
  page: Ref<number>,
  pageSize: Ref<number>,
  search: Ref<string>,
) {
  const request = useCompanyFetch();
  const scope = useCompanyScope();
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
        identity.value.user?.isInstallationAdmin === true,
      staleTime: 0,
    })),
  );
  return {
    ...query,
    data: computed(() =>
      !query.error.value && identity.value?.user?.isInstallationAdmin
        ? query.data.value
        : undefined,
    ),
  };
}
