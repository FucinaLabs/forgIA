import type { RepositoryRecord } from "#shared/schemas/repositories";
import { sameListScope } from "~/utils/list-placeholder";
import { queryOptions } from "@tanstack/vue-query";
import type {
  ProjectAccess,
  ProjectClients,
  ProjectList,
  ProjectListInput,
  ProjectParticipants,
  ProjectRecord,
} from "#shared/types/projects";
export const projectKeys = {
  all: (personId: string) => ["projects", personId] as const,
};
export function projectListOptions(
  personId: string,
  input: ProjectListInput,
  request: ReturnType<typeof useRequestFetch>,
) {
  return queryOptions<ProjectList>({
    queryKey: [...projectKeys.all(personId), "list", input],
    placeholderData: (previous, query) =>
      sameListScope(query?.queryKey, [
        ...projectKeys.all(personId),
        "list",
        input,
      ])
        ? previous
        : undefined,
    queryFn: ({ signal }) =>
      request<ProjectList>("/api/projects", { query: input, signal, retry: 0 }),
    staleTime: 0,
    meta: { ssr: true },
  });
}
export interface ProjectResources {
  detail: ProjectRecord;
  repositories: { items: RepositoryRecord[] };
  participants: ProjectParticipants;
  access: ProjectAccess;
}
export function projectResourceOptions<Area extends keyof ProjectResources>(
  personId: string,
  id: string,
  area: Area,
  request: ReturnType<typeof useRequestFetch>,
) {
  return {
    queryKey: [...projectKeys.all(personId), id, area],
    queryFn: async ({
      signal,
    }: {
      signal: AbortSignal;
    }): Promise<ProjectResources[Area]> =>
      await request<ProjectResources[Area]>(
        `/api/projects/${encodeURIComponent(id)}${area === "detail" ? "" : `/${area}`}`,
        { signal, retry: 0 },
      ),
    staleTime: 0,
    meta: { ssr: true },
  };
}
export function projectSearchOptions(
  personId: string,
  kind: "clients",
  id: string,
  input: { q: string; page: number },
  request: ReturnType<typeof useRequestFetch>,
) {
  return queryOptions({
    queryKey: [...projectKeys.all(personId), "search", kind, id, input],
    queryFn: ({ signal }) =>
      request<ProjectClients>("/api/projects/clients", {
        query: input,
        signal,
        retry: 0,
      }),
    staleTime: 0,
    meta: { ssr: true },
  });
}
