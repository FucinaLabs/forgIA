import { queryOptions } from "@tanstack/vue-query";
import type { AiConnection } from "#shared/schemas/ai";
export const aiKey = (scope: string) => ["ai", scope] as const;
export function aiOptions(
  request: ReturnType<typeof useOrganizationFetch>,
  scope: string,
) {
  return queryOptions({
    queryKey: aiKey(scope),
    queryFn: ({ signal }) =>
      request<{ items: AiConnection[] }>("/api/ai", { signal, retry: 0 }),
  });
}
