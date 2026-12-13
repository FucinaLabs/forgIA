export default defineNuxtRouteMiddleware(async (to) => {
  const { identity: state, refreshIdentity } = useIdentity();
  const nuxt = useNuxtApp();
  const identity =
    nuxt.isHydrating && nuxt.payload.serverRendered && state.value
      ? state.value
      : await refreshIdentity();
  if (identity.state === "setup" && to.path !== "/configurazione")
    return navigateTo("/configurazione");
  if (identity.state === "enroll" && to.path !== "/sicurezza")
    return navigateTo("/sicurezza");
  if (
    ["anonymous", "reauthenticate"].includes(identity.state) &&
    !["/accesso", "/invito", "/recupero"].includes(to.path)
  )
    return navigateTo("/accesso");
  if (
    identity.state === "authenticated" &&
    ["/accesso", "/configurazione", "/recupero"].includes(to.path)
  )
    return navigateTo("/");
  if (
    identity.state === "authenticated" &&
    [
      "/utenti",
      "/persone",
      "/impostazioni",
      "/accessi",
      "/audit-log",
      "/monitor",
    ].includes(to.path) &&
    !identity.user?.isAdmin
  )
    return navigateTo("/");
  if (to.path === "/aziende" && !identity.user?.isInstallationAdmin)
    return navigateTo("/");
  if (identity.state === "authenticated") {
    const section =
      to.path === "/clienti"
        ? "clients.view"
        : to.path === "/progetti"
          ? "projects.view"
          : to.path === "/integrazioni"
            ? "integrations.view"
            : null;
    if (section && !identity.capabilities.includes(section))
      return navigateTo("/");
  }
  if (
    identity.state === "authenticated" &&
    to.path === "/inviti" &&
    !identity.capabilities.includes("people.invite")
  )
    return navigateTo("/");
});
