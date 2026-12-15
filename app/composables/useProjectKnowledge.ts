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
    queryFn: () =>
      request<ProjectKnowledgeList>(
        `/api/projects/${projectId.value}/knowledge`,
      ),
  });

  function invalidate() {
    return queryClient.invalidateQueries({
      queryKey: ["company", scope, "project-knowledge", projectId.value],
    });
  }

  return { ...query, invalidate };
}
