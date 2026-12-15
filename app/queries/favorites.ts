import { queryOptions } from "@tanstack/vue-query";
import type { FavoriteList } from "#shared/types/favorites";

export const favoriteKeys = {
  all: (personId: string) => ["favorites", personId] as const,
};

export function favoriteListOptions(
  personId: MaybeRefOrGetter<string>,
  request: ReturnType<typeof useRequestFetch>,
  enabled?: MaybeRefOrGetter<boolean>,
) {
  return queryOptions<FavoriteList>({
    queryKey: computed(() => favoriteKeys.all(toValue(personId))),
    enabled,
    queryFn: ({ signal }) =>
      request<FavoriteList>("/api/favorites", { signal, retry: 0 }),
    meta: { ssr: true },
  });
}
