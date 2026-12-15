export function useUrlQuerySync(
  buildUpdates: () => Record<string, string | number | undefined | null>,
  options?: { enabled?: () => boolean },
) {
  const route = useRoute();
  const router = useRouter();

  function syncToUrl() {
    if (!import.meta.client) return;
    if (options?.enabled && !options.enabled()) return;
    const { next, changed } = mergeUrlQuery(route.query, buildUpdates());
    if (!changed) return;
    void router.replace({ query: next, hash: route.hash });
  }

  return { route, router, syncToUrl };
}
