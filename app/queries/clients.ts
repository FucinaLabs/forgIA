import { sameListScope } from "~/utils/list-placeholder";
import { queryOptions } from "@tanstack/vue-query";
import type {
  ClientList,
  ClientListInput,
  ClientRecord,
} from "#shared/types/clients";

export const clientKeys = {
  all: (personId: string) => ["clients", personId] as const,
  detail: (personId: string, id: string) =>
    ["clients", personId, "detail", id] as const,
};
export function clientListOptions(
  personId: string,
  input: ClientListInput,
  request: ReturnType<typeof useRequestFetch>,
) {
  return queryOptions<ClientList>({
    queryKey: [...clientKeys.all(personId), "list", input],
    placeholderData: (previous, query) =>
      sameListScope(query?.queryKey, [
        ...clientKeys.all(personId),
        "list",
        input,
      ])
        ? previous
        : undefined,
    queryFn: ({ signal }) =>
      request<ClientList>("/api/clients", { query: input, signal, retry: 0 }),
    meta: { ssr: true },
  });
}
export function clientDetailOptions(
  personId: string,
  id: string,
  request: ReturnType<typeof useRequestFetch>,
) {
  return queryOptions({
    queryKey: clientKeys.detail(personId, id),
    queryFn: ({ signal }) =>
      request<ClientRecord>(`/api/clients/${encodeURIComponent(id)}`, {
        signal,
        retry: 0,
      }),
    // Revalidate scoped access on each detail mount, even with a warm cache.
    staleTime: 0,
    meta: { ssr: true },
  });
}
