/** SSR and the first hydration render agree; later SPA mounts are ready immediately. */
export function useHydrationReady() {
  const ready = ref(import.meta.client && !useNuxtApp().isHydrating);
  onMounted(() => {
    ready.value = true;
  });
  return ready;
}
