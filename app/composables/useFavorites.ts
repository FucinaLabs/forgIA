import { useQuery } from "@tanstack/vue-query";
import type { FavoriteResourceType } from "#shared/types/favorites";
import { favoriteKeys, favoriteListOptions } from "~/queries/favorites";

export function useFavorites() {
  const scope = useOrganizationScope();
  const request = useOrganizationFetch();
  const { identity } = useIdentity();
  const { $queryClient } = useNuxtApp();
  const { run, busy, error: actionError } = useAction();

  const enabled = computed(() => identity.value?.state === "authenticated");
  const query = useQuery(favoriteListOptions(scope, request, enabled));

  const items = computed(() => query.data.value?.items ?? []);

  function isFavorite(type: FavoriteResourceType, id: string) {
    return items.value.some((item) => item.type === type && item.id === id);
  }

  async function toggleFavorite(type: FavoriteResourceType, id: string) {
    const next = !isFavorite(type, id);
    await run(async () => {
      await request("/api/favorites", {
        method: "PUT",
        body: { type, id, favorite: next },
      });
      await $queryClient.invalidateQueries({
        queryKey: favoriteKeys.all(scope),
      });
    });
  }

  return {
    items,
    isPending: query.isPending,
    isFetching: query.isFetching,
    error: computed(() => actionError.value || query.error.value),
    actionError,
    refetch: query.refetch,
    suspense: query.suspense,
    busy,
    isFavorite,
    toggleFavorite,
  };
}
