import type {
  ActivityPageQuery,
  ActivityList,
} from "#shared/schemas/pagination";
import { queryOptions } from "@tanstack/vue-query";
import type {
  SavedInterview,
  InterviewSummary,
} from "#shared/schemas/saved-interviews";
type Request = ReturnType<typeof useOrganizationFetch>;
export const interviewKeys = {
  project: (scope: string, projectId: string) =>
    ["interviews", scope, projectId] as const,
  detail: (scope: string, projectId: string, id: string) =>
    ["interviews", scope, projectId, id] as const,
};
export function interviewListOptions(
  request: Request,
  scope: string,
  projectId: string,
  connectionId: string,
  filters: ActivityPageQuery,
) {
  return queryOptions({
    queryKey: [
      ...interviewKeys.project(scope, projectId),
      connectionId,
      filters,
    ],

    queryFn: ({ signal }) =>
      request<ActivityList<InterviewSummary> & { scopeTotal: number }>(
        `/api/projects/${projectId}/interviews`,
        { signal, retry: 0, query: { connectionId, ...filters } },
      ),
    refetchInterval: (query: { state: { data?: { active: boolean } } }) =>
      query.state.data?.active ? 3000 : false,
  });
}
export function interviewOptions(
  request: Request,
  scope: string,
  projectId: string,
  id: string,
) {
  return queryOptions({
    queryKey: interviewKeys.detail(scope, projectId, id),
    queryFn: ({ signal }) =>
      request<SavedInterview>(`/api/projects/${projectId}/interviews/${id}`, {
        signal,
        retry: 0,
      }),
  });
}
