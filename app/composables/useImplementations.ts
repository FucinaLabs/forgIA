import type {
  ActivityPageQuery,
  ActivityList,
} from "#shared/schemas/pagination";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import type {
  ImplementationCommand,
  ImplementationCreate,
  ImplementationDetail,
  ImplementationDiffStats,
  ImplementationEffectiveSettings,
  ImplementationProjectSettingsInput,
  ImplementationSummary,
} from "#shared/schemas/implementations";

export function useImplementationsList(
  projectId: Ref<string>,
  filters: Ref<ActivityPageQuery & { q: string }>,
) {
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: computed(
      () =>
        [
          "company",
          scope,
          "implementations",
          projectId.value,
          filters.value,
        ] as const,
    ),
    enabled: computed(() => !!projectId.value),
    queryFn: ({ queryKey: key, signal }) =>
      request<ActivityList<ImplementationSummary>>(
        `/api/projects/${key[3]}/implementations`,
        { signal, query: key[4] },
      ),
    refetchInterval: (q) => (q.state.data?.active ? 4000 : false),
  });

  function invalidate() {
    return queryClient.invalidateQueries({
      queryKey: ["company", scope, "implementations", projectId.value],
    });
  }

  return { ...query, invalidate };
}

export function useImplementationDetail(
  projectId: Ref<string>,
  implementationId: Ref<string>,
) {
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: computed(
      () =>
        [
          "company",
          scope,
          "implementation",
          projectId.value,
          implementationId.value,
        ] as const,
    ),
    enabled: computed(() => !!projectId.value && !!implementationId.value),
    queryFn: ({ queryKey: key, signal }) =>
      request<ImplementationDetail>(
        `/api/projects/${key[3]}/implementations/${key[4]}`,
        { signal },
      ),
    refetchInterval: (q) => {
      const state = q.state.data?.state;
      return state === "queued" || state === "running" || state === "pushing"
        ? 4000
        : false;
    },
  });

  function invalidate() {
    return queryClient.invalidateQueries({
      queryKey: [
        "company",
        scope,
        "implementation",
        projectId.value,
        implementationId.value,
      ],
    });
  }

  return { ...query, invalidate };
}

export function useImplementationSettings(projectId: Ref<string>) {
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: computed(
      () =>
        ["company", scope, "implementation-settings", projectId.value] as const,
    ),
    enabled: computed(() => !!projectId.value),
    queryFn: ({ queryKey: key, signal }) =>
      request<ImplementationEffectiveSettings>(
        `/api/projects/${key[3]}/implementations/settings`,
        { signal },
      ),
  });

  function invalidate() {
    return queryClient.invalidateQueries({
      queryKey: ["company", scope, "implementation-settings", projectId.value],
    });
  }

  return { ...query, invalidate };
}

export function useImplementationActions(projectId: Ref<string>) {
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const queryClient = useQueryClient();
  // Use local useAction() instead of Vue Query mutationCache so ephemeral Git tokens never enter caches.
  const action = useAction();

  async function invalidateAll(implementationId?: string) {
    await queryClient.invalidateQueries({
      queryKey: ["company", scope, "implementations", projectId.value],
    });
    if (implementationId) {
      await queryClient.invalidateQueries({
        queryKey: [
          "company",
          scope,
          "implementation",
          projectId.value,
          implementationId,
        ],
      });
    }
  }

  const create = (payload: ImplementationCreate) =>
    action.run(async () => {
      const result = await request<ImplementationDetail>(
        `/api/projects/${projectId.value}/implementations`,
        { method: "POST", body: payload },
      );
      await invalidateAll(result.id);
      return result;
    });

  const command = (implementationId: string, payload: ImplementationCommand) =>
    action.run(async () => {
      const result = await request<ImplementationDetail | { ok: true }>(
        `/api/projects/${projectId.value}/implementations/${implementationId}`,
        { method: "POST", body: payload },
      );
      await invalidateAll(implementationId);
      return result;
    });

  const saveSettings = (payload: ImplementationProjectSettingsInput) =>
    action.run(async () => {
      const result = await request<ImplementationEffectiveSettings>(
        `/api/projects/${projectId.value}/implementations/settings`,
        { method: "PUT", body: payload },
      );
      await queryClient.invalidateQueries({
        queryKey: [
          "company",
          scope,
          "implementation-settings",
          projectId.value,
        ],
      });
      return result;
    });

  const fetchDiff = (implementationId: string, repositoryId: string) =>
    request<{
      repositoryName: string;
      branchName: string;
      stats: ImplementationDiffStats | null;
      diff: string;
    }>(
      `/api/projects/${projectId.value}/implementations/${implementationId}/diff`,
      { query: { repositoryId } },
    );

  return {
    busy: action.busy,
    error: action.error,
    create,
    command,
    saveSettings,
    fetchDiff,
  };
}
