const PUBLIC_PATHS = new Set(["/accesso", "/invito", "/recupero"]);
const AUTH_REDIRECT_PATHS = new Set([
  "/accesso",
  "/configurazione",
  "/recupero",
]);
const ADMIN_PATHS = new Set([
  "/utenti",
  "/persone",
  "/impostazioni",
  "/accessi",
  "/monitor",
]);
const SECTION_CAPABILITIES = {
  "/clienti": "clients.view",
  "/progetti": "projects.view",
  "/integrazioni": "integrations.view",
  "/inviti": "people.invite",
} as const;

function resolveRedirectTarget(
  identity: {
    state: string;
    user?: { isAdmin?: boolean; isInstallationAdmin?: boolean } | null;
    capabilities: readonly string[];
  },
  path: string,
): string | null {
  if (identity.state === "setup")
    return path === "/configurazione" ? null : "/configurazione";
  if (identity.state === "enroll")
    return path === "/sicurezza" ? null : "/sicurezza";
  if (identity.state === "anonymous" || identity.state === "reauthenticate")
    return PUBLIC_PATHS.has(path) ? null : "/accesso";
  if (AUTH_REDIRECT_PATHS.has(path)) return "/";
  if (ADMIN_PATHS.has(path) && !identity.user?.isAdmin) return "/";
  if (
    ["/aziende", "/organizzazioni"].includes(path) &&
    !identity.user?.isInstallationAdmin
  )
    return "/";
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
