import { useQuery, useQueryClient } from "@tanstack/vue-query";
import type { OrganizationKnowledgeList } from "#shared/schemas/knowledge";

export function useOrganizationKnowledge() {
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: computed(
      () => ["company", scope, "organization-knowledge"] as const,
    ),
    queryFn: ({ signal }) =>
      request<OrganizationKnowledgeList>("/api/knowledge", { signal }),
  });

  function invalidate() {
    return queryClient.invalidateQueries({
      queryKey: ["company", scope, "organization-knowledge"],
    });
  }

  return { ...query, invalidate };
}
