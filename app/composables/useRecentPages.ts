export interface RecentPageItem {
  to: string;
  label: string;
  icon: string;
}

const MAX_RECENT_PAGES = 8;

export function useRecentPages() {
  const { tx } = useAppLocale();
  const route = useRoute();
  const { identity } = useIdentity();
  const { project, client } = useNavigationContext();
  const scope = useCompanyScope();
  const items = useState<RecentPageItem[]>("recent-pages", () => []);
  const lastScope = useState<string>("recent-pages-scope", () => "");

  function resolvePage(): RecentPageItem | null {
    if (identity.value?.state !== "authenticated") return null;
    const path = route.path;
    const hash = route.hash || "";
    const to = `${path}${hash}`;

    if (path === "/")
      return { to, label: tx("Dashboard"), icon: "i-lucide-house" };
    if (path === "/clienti")
      return { to, label: tx("Clienti"), icon: "i-lucide-building-2" };
    if (path.startsWith("/clienti/")) {
      const base = client.value?.name || tx("Cliente");
      return {
        to,
        label: hash === "#progetti" ? `${base} · ${tx("Progetti")}` : base,
        icon: "i-lucide-building-2",
      };
    }
    if (path === "/progetti")
      return { to, label: tx("Progetti"), icon: "i-lucide-folder-code" };
    if (path.startsWith("/progetti/")) {
      const base = project.value?.name || tx("Progetto");
      const sectionLabels: Record<string, string> = {
        "#repository": tx("Repository"),
        "#ticket": tx("Ticket"),
        "#knowledge": tx("Knowledge"),
        "#partecipanti": tx("Partecipanti"),
      };
      const section = sectionLabels[hash];
      return {
        to,
        label: section ? `${base} · ${section}` : base,
        icon: "i-lucide-folder-code",
      };
    }
    if (path === "/integrazioni")
      return { to, label: tx("Integrazioni"), icon: "i-lucide-plug" };
    if (path === "/utenti")
      return {
        to,
        label: hash === "#ruoli" ? tx("Ruoli") : tx("Utenti"),
        icon: "i-lucide-users",
      };
    if (path === "/impostazioni")
      return {
        to,
        label: hash === "#inviti" ? tx("Inviti") : tx("Impostazioni"),
        icon: "i-lucide-settings",
      };
    if (path === "/inviti")
      return { to, label: tx("Inviti"), icon: "i-lucide-mail" };
    if (path === "/monitor")
      return { to, label: tx("Monitor"), icon: "i-lucide-scroll-text" };
    if (path === "/profilo")
      return { to, label: tx("Profilo"), icon: "i-lucide-user" };
    if (path === "/sicurezza")
      return { to, label: tx("Sicurezza"), icon: "i-lucide-shield-check" };
    if (path === "/design-system")
      return { to, label: tx("Design System"), icon: "i-lucide-palette" };
    return null;
  }

  function recordCurrent() {
    if (identity.value?.state !== "authenticated") {
      items.value = [];
      return;
    }
    if (lastScope.value && lastScope.value !== scope) items.value = [];
    lastScope.value = scope;

    const entry = resolvePage();
    if (!entry) return;
    const filtered = items.value.filter((item) => item.to !== entry.to);
    items.value = [entry, ...filtered].slice(0, MAX_RECENT_PAGES);
  }

  if (import.meta.client) {
    watch(
      [
        () => route.path,
        () => route.hash,
        () => identity.value?.state,
        () => project.value?.name,
        () => client.value?.name,
      ],
      recordCurrent,
      { immediate: true },
    );
  }

  return { items: readonly(items) };
}
