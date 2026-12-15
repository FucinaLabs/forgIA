import { useQuery } from "@tanstack/vue-query";
import type { TicketingSystem } from "#shared/schemas/ticketing";
export function useTicketingSystems(enabled: Ref<boolean> = ref(true)) {
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  return useQuery({
    queryKey: ["ticketing", scope, "systems"],
    queryFn: ({ signal }) =>
      request<{ items: TicketingSystem[] }>("/api/ticketing/systems", {
        signal,
        retry: 0,
      }),
    enabled,
  });
}
