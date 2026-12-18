import { useQuery, useQueryClient } from "@tanstack/vue-query";
import type { ProjectKnowledgeList } from "#shared/schemas/knowledge";

export function useProjectKnowledge(projectId: Ref<string>) {
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: computed(
      () => ["company", scope, "project-knowledge", projectId.value] as const,
    ),
    enabled: computed(() => !!projectId.value),
    queryFn: ({ queryKey: key, signal }) =>
      request<ProjectKnowledgeList>(`/api/projects/${key[3]}/knowledge`, {
        signal,
      }),
  });

  function invalidate() {
    return queryClient.invalidateQueries({
      queryKey: ["company", scope, "project-knowledge", projectId.value],
    });
  }

  return { ...query, invalidate };
}
