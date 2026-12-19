import { useQuery } from "@tanstack/vue-query";
import type {
  DiagnosticKind,
  DiagnosticSource,
  DiagnosticsPage,
} from "#shared/types/diagnostics";

export function useDiagnostics(
  enabled: Ref<boolean>,
  page: Ref<number>,
  pageSize: Ref<number>,
  search: Ref<string>,
  kind: Ref<"all" | DiagnosticKind> = ref("all"),
  source: Ref<"all" | DiagnosticSource> = ref("all"),
) {
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const { identity } = useIdentity();
  const config = useRuntimeConfig();
  const diagnosticsEnabled = computed(
    () =>
      config.public.diagnosticsEnabled !== false &&
      String(config.public.diagnosticsEnabled) !== "false",
  );
  const query = useQuery(
    computed(() => ({
      queryKey: [
        "diagnostics",
        scope,
        page.value,
        pageSize.value,
        search.value,
        kind.value,
        source.value,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<DiagnosticsPage>("/api/admin/diagnostics", {
          query: {
            page: page.value,
            pageSize: pageSize.value,
            q: search.value,
            kind: kind.value,
            source: source.value,
          },
          signal,
          retry: 0,
        }),
      enabled:
        diagnosticsEnabled.value &&
        enabled.value &&
        identity.value?.state === "authenticated" &&
        identity.value.user?.isAdmin === true,
      refetchOnMount: "always",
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
