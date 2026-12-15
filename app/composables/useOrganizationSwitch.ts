export function useOrganizationSwitch() {
  const { identity } = useIdentity();
  const { $queryClient } = useNuxtApp();
  const selected = useCookie<string | null>("forgia-organization", {
    sameSite: "lax",
    maxAge: 31536000,
  });
  const busy = ref(false);
  async function change(id: string, path = "/") {
    if (busy.value) return;
    if (id === identity.value?.organizationId) {
      await navigateTo(path);
      return;
    }
    busy.value = true;
    await $queryClient.cancelQueries();
    selected.value = id;
    await nextTick();
    // Keep the authenticated shell mounted until the full reload completes.
    window.location.assign(path);
  }
  return { change, busy };
}
