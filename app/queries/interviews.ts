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
) {
  return queryOptions({
    queryKey: [...interviewKeys.project(scope, projectId), connectionId],
    refetchInterval: (query: {
      state: { data?: { items: InterviewSummary[] } };
    }) =>
      query.state.data?.items.some((item) =>
        ["running", "publishing"].includes(item.state),
      )
        ? 3000
        : false,
    queryFn: ({ signal }) =>
      request<{ items: InterviewSummary[] }>(
        `/api/projects/${projectId}/interviews`,
        { signal, retry: 0, query: { connectionId } },
      ),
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
