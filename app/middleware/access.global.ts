const PUBLIC_PATHS = new Set(["/login", "/invite", "/recovery"]);
const AUTH_REDIRECT_PATHS = new Set(["/login", "/setup", "/recovery"]);
const ADMIN_PATHS = new Set([
  "/users",
  "/settings",
  "/invitations",
  "/monitor",
]);
const SECTION_CAPABILITIES = {
  "/clients": "clients.view",
  "/projects": "projects.view",
  "/integrations": "integrations.view",
  "/invitations": "people.invite",
} as const;

function resolveRedirectTarget(
  identity: {
    state: string;
    user?: { isAdmin?: boolean; isInstallationAdmin?: boolean } | null;
    capabilities: readonly string[];
  },
  path: string,
): string | null {
  if (identity.state === "setup") return path === "/setup" ? null : "/setup";
  if (identity.state === "enroll")
    return path === "/security" ? null : "/security";
  if (identity.state === "anonymous" || identity.state === "reauthenticate")
    return PUBLIC_PATHS.has(path) ? null : "/login";
  if (AUTH_REDIRECT_PATHS.has(path)) return "/";
  if (ADMIN_PATHS.has(path) && !identity.user?.isAdmin) return "/";
  if (path in SECTION_CAPABILITIES) {
    const required =
      SECTION_CAPABILITIES[path as keyof typeof SECTION_CAPABILITIES];
    if (!identity.capabilities.includes(required)) return "/";
  }
  return null;
}

export default defineNuxtRouteMiddleware(async (to) => {
  const { identity: state, refreshIdentity } = useIdentity();
  const nuxt = useNuxtApp();
  const identity =
    nuxt.isHydrating && nuxt.payload.serverRendered && state.value
      ? state.value
      : await refreshIdentity();
  const target = resolveRedirectTarget(identity, to.path);
  if (target) return navigateTo(target);
});
