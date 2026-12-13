import { queryOptions } from "@tanstack/vue-query";
import type { AccessOverview } from "#shared/types/access";
import type { AdminOverview } from "#shared/types/identity";

export const accessKeys = {
  all: (personId: string) => ["admin", personId, "access"] as const,
};
export function accessOverviewOptions(
  personId: string,
  request: ReturnType<typeof useRequestFetch>,
) {
  return queryOptions({
    queryKey: accessKeys.all(personId),
    queryFn: ({ signal }) =>
      request<AccessOverview>("/api/admin/access", { signal, retry: 0 }),
    meta: { ssr: true },
  });
}

export function invitationSettingsOptions(
  personId: string,
  request: ReturnType<typeof useRequestFetch>,
) {
  return queryOptions({
    queryKey: ["invitations", personId, "settings"],
    queryFn: ({ signal }) =>
      request<AdminOverview["settings"]>("/api/invitations/settings", {
        signal,
        retry: 0,
      }),
    meta: { ssr: true },
  });
}
