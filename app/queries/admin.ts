import { queryOptions } from "@tanstack/vue-query";
import type { AdminOverview } from "#shared/types/identity";

export const adminKeys = {
  all: (personId: string) => ["admin", personId] as const,
  overview: (personId: string) => ["admin", personId, "overview"] as const,
};

export function adminOverviewOptions(
  personId: string,
  request: ReturnType<typeof useRequestFetch>,
) {
  return queryOptions({
    queryKey: adminKeys.overview(personId),
    queryFn: ({ signal }) =>
      request<AdminOverview>("/api/admin/overview", { signal, retry: 0 }),
    meta: { ssr: true },
  });
}
