import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import type {
  MonitorSettings,
  MonitorSettingsPatch,
} from "#shared/schemas/monitor-settings";

export function useMonitorSettings() {
  const request = useOrganizationFetch();
  const client = useQueryClient();
  const { identity } = useIdentity();

  const query = useQuery(
    computed(() => ({
      queryKey: ["admin-monitor-settings"],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<MonitorSettings>("/api/admin/monitor-settings", {
          signal,
          retry: 0,
        }),
      enabled:
        identity.value?.state === "authenticated" &&
        identity.value.user?.isAdmin === true,
      staleTime: 10000,
    })),
  );

  const update = useMutation({
    mutationFn: (patch: MonitorSettingsPatch) =>
      request<MonitorSettings>("/api/admin/monitor-settings", {
        method: "PATCH",
        body: patch,
      }),
    onSuccess: (next) => {
      client.setQueryData(["admin-monitor-settings"], next);
    },
  });

  return {
    settings: computed(() => query.data.value),
    isLoading: query.isPending,
    isSaving: update.isPending,
    error: query.error,
    save: update.mutateAsync,
    refetch: query.refetch,
  };
}
