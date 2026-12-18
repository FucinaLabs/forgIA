import { useQuery } from "@tanstack/vue-query";
import type { AuditLog } from "#shared/types/audit";
export function useAuditLog(
  scope: Ref<"company" | "installation">,
  page: Ref<number>,
  filters: Ref<Record<string, string>> = ref({}),
  pageSize: Ref<number> = ref(50),
) {
  const request = useOrganizationFetch();
  const actor = useOrganizationScope();
  const { identity } = useIdentity();
  const query = useQuery(
    computed(() => ({
      queryKey: [
        "audit",
        actor,
        scope.value,
        page.value,
        filters.value,
        pageSize.value,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<AuditLog>("/api/admin/audit", {
          query: {
            scope: scope.value,
            page: page.value,
            pageSize: pageSize.value,
            ...Object.fromEntries(
              Object.entries(filters.value).filter(([, value]) => value),
            ),
          },
          signal,
          retry: 0,
        }),
      enabled:
        identity.value?.state === "authenticated" &&
        identity.value.user?.isAdmin === true,
      placeholderData: (
        previous: AuditLog | undefined,
        query: { queryKey: readonly unknown[] } | undefined,
      ) =>
        query?.queryKey[1] === actor &&
        query?.queryKey[2] === scope.value &&
        JSON.stringify(query?.queryKey[4]) === JSON.stringify(filters.value) &&
        query?.queryKey[5] === pageSize.value
          ? previous
          : undefined,
      staleTime: 0,
      meta: { ssr: true },
    })),
  );
  onServerPrefetch(async () => {
    if (identity.value?.user?.isAdmin)
      await query.suspense().catch(() => undefined);
  });
  return {
    ...query,
    data: computed(() =>
      !query.error.value && identity.value?.user?.isAdmin
        ? query.data.value
        : undefined,
    ),
  };
}
