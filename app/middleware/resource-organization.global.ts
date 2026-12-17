import { z } from "zod";
export default defineNuxtRouteMiddleware(async (to, from) => {
  const { identity, refreshIdentity } = useIdentity();
  if (identity.value?.state !== "authenticated") return;
  const nuxt = useNuxtApp();
  // SSR may use the target as its initial "from" route; it must still resolve deep links.
  if (
    import.meta.client &&
    ((nuxt.isHydrating && nuxt.payload.serverRendered) || to.path === from.path)
  )
    return;
  const match = to.path.match(/^\/(clients|projects)\/([^/]+)$/);
  if (!match || !z.uuid().safeParse(match[2]).success) return;
  const request = useOrganizationFetch();
  let resolved: { organizationId: string };
  try {
    resolved = await request("/api/navigation/resolve", {
      query: {
        kind: match[1] === "projects" ? "project" : "client",
        id: match[2],
      },
      retry: 0,
    });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "statusCode" in error &&
      error.statusCode === 404
    ) {
      const section =
        match[1] === "projects" ? "projects.view" : "clients.view";
      if (!identity.value?.capabilities.includes(section))
        return navigateTo("/");
      return;
    }
    throw error;
  }
  if (resolved.organizationId === identity.value?.organizationId) return;
  await refreshIdentity(resolved.organizationId);
  if (import.meta.client) {
    await nextTick();
    return navigateTo(to.fullPath, { external: true });
  }
});
