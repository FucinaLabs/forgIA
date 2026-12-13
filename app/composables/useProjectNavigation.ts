/** Explicit URL provenance survives refresh/new tabs without a global navigation history. */
export function useProjectNavigation() {
  const route = useRoute();
  const fromClient = computed(() => route.query.from === "client");
  function projectLink(id: string, hash = "", clientOrigin = fromClient.value) {
    return `/progetti/${id}${clientOrigin ? "?from=client" : ""}${hash}`;
  }
  return { fromClient, projectLink };
}
