export interface RecentPageItem {
  to: string;
  label: string;
  icon: string;
}

const MAX_RECENT_PAGES = 8;
const MAX_HISTORY_ENTRIES = 30;

export function useRecentPages() {
  const { tx } = useAppLocale();
  const route = useRoute();
  const { identity } = useIdentity();
  const { project, client } = useNavigationContext();
  // The shell can unmount on logout before its watcher observes the reset.
  // Two people in the same organization must never share recent pages.
  const scope = computed(
    () =>
      `${identity.value?.organizationId || "default"}:${identity.value?.user?.id || "anonymous"}`,
  );
  const items = useState<RecentPageItem[]>("recent-pages", () => []);
  const history = useState<string[]>("recent-history", () => []);
  const cursor = useState<number>("recent-history-cursor", () => -1);
  const pendingTarget = useState<string | null>(
    "recent-history-pending",
    () => null,
  );
  const lastScope = useState<string>("recent-pages-scope", () => "");

  function resolvePage(): RecentPageItem | null {
    if (identity.value?.state !== "authenticated") return null;
    const path = route.path;
    const hash = route.hash || "";
    const to = `${path}${hash}`;

    if (path === "/")
      return { to, label: tx("Dashboard"), icon: "i-lucide-house" };
    if (path === "/clients")
      return { to, label: tx("Clienti"), icon: "i-lucide-building-2" };
    if (path.startsWith("/clients/")) {
      const base = client.value?.name || tx("Cliente");
      return {
        to,
        label: hash === "#projects" ? `${base} · ${tx("Progetti")}` : base,
        icon: "i-lucide-building-2",
      };
    }
    if (path === "/projects")
      return { to, label: tx("Progetti"), icon: "i-lucide-folder-code" };
    if (path.startsWith("/projects/")) {
      const base = project.value?.name || tx("Progetto");
      const sectionLabels: Record<string, string> = {
        "#repository": tx("Repository"),
        "#ticket": tx("Ticket"),
        "#implementations": tx("Implementazioni"),
        "#knowledge": tx("Knowledge"),
        "#ai-exclusions": tx("Esclusioni AI"),
        "#participants": tx("Partecipanti"),
      };
      const section = sectionLabels[hash];
      return {
        to,
        label: section ? `${base} · ${section}` : base,
        icon: "i-lucide-folder-code",
      };
    }
    if (path === "/integrations")
      return { to, label: tx("Integrazioni"), icon: "i-lucide-plug" };
    if (path === "/users")
      return {
        to,
        label: hash === "#roles" ? tx("Ruoli") : tx("Utenti"),
        icon: "i-lucide-users",
      };
    if (path === "/settings") {
      const settingsLabels: Record<string, string> = {
        "#invitations": tx("Inviti"),
        "#knowledge": tx("Knowledge"),
        "#ai-exclusions": tx("Esclusioni AI"),
      };
      const section = settingsLabels[hash];
      return {
        to,
        label: section
          ? `${tx("Impostazioni")} · ${section}`
          : tx("Impostazioni"),
        icon: "i-lucide-settings",
      };
    }
    if (path === "/invitations")
      return { to, label: tx("Inviti"), icon: "i-lucide-mail" };
    if (path === "/monitor")
      return { to, label: tx("Monitor"), icon: "i-lucide-scroll-text" };
    if (path === "/profile")
      return { to, label: tx("Profilo"), icon: "i-lucide-user" };
    if (path === "/security")
      return { to, label: tx("Sicurezza"), icon: "i-lucide-shield-check" };
    return null;
  }

  function resetState() {
    items.value = [];
    history.value = [];
    cursor.value = -1;
    pendingTarget.value = null;
  }

  function recordCurrent() {
    if (identity.value?.state !== "authenticated") {
      resetState();
      return;
    }
    if (lastScope.value && lastScope.value !== scope.value) resetState();
    lastScope.value = scope.value;

    const entry = resolvePage();
    if (!entry) return;
    const filtered = items.value.filter((item) => item.to !== entry.to);
    items.value = [entry, ...filtered].slice(0, MAX_RECENT_PAGES);

    if (pendingTarget.value === entry.to) {
      pendingTarget.value = null;
      return;
    }
    if (history.value[cursor.value] === entry.to) return;

    const branch = history.value.slice(0, cursor.value + 1);
    history.value = [...branch, entry.to].slice(-MAX_HISTORY_ENTRIES);
    cursor.value = history.value.length - 1;
  }

  const canGoBack = computed(() => cursor.value > 0);
  const canGoForward = computed(
    () => cursor.value >= 0 && cursor.value < history.value.length - 1,
  );

  async function goBack() {
    if (!canGoBack.value) return;
    cursor.value -= 1;
    const target = history.value[cursor.value]!;
    pendingTarget.value = target;
    await navigateTo(target);
  }

  async function goForward() {
    if (!canGoForward.value) return;
    cursor.value += 1;
    const target = history.value[cursor.value]!;
    pendingTarget.value = target;
    await navigateTo(target);
  }

  if (import.meta.client) {
    watch(
      [
        () => route.path,
        () => route.hash,
        () => identity.value?.state,
        scope,
        () => project.value?.name,
        () => client.value?.name,
      ],
      recordCurrent,
      { immediate: true },
    );
  }

  return {
    items: readonly(items),
    canGoBack,
    canGoForward,
    goBack,
    goForward,
  };
}
