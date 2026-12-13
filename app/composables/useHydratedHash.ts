/** Fragments are not sent to the server. Read them only after hydration. */
export function useHydratedHash() {
  const route = useRoute();
  const mounted = useHydrationReady();
  return computed(() => (mounted.value ? route.hash : ""));
}
