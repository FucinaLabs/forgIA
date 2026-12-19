<script setup lang="ts">
const { tx } = useAppLocale();
const { collapsed, toggle } = useSidebar();
const config = useRuntimeConfig();
const router = useRouter();
const versionOpen = ref(false);
const adminPaths = ["/users", "/monitor", "/settings", "/invitations"];
const { identity } = useIdentity();
const route = useRoute();
const hash = useHydratedHash();
const { project, client, clientDetail } = useNavigationContext();
const { fromClient, projectLink } = useProjectNavigation();
const companyLinks = computed(() => [
  {
    to: "/",
    get label() {
      return tx("Dashboard");
    },
    icon: "i-lucide-house",
  },
  ...(identity.value?.capabilities.includes("clients.view")
    ? [
        {
          to: "/clients",
          get label() {
            return tx("Clienti");
          },
          icon: "i-lucide-building-2",
        },
      ]
    : []),
  ...(identity.value?.capabilities.includes("projects.view")
    ? [
        {
          to: "/projects",
          get label() {
            return tx("Progetti");
          },
          icon: "i-lucide-folder-code",
        },
      ]
    : []),
  ...(identity.value?.capabilities.includes("integrations.view")
    ? [
        {
          to: "/integrations",
          label: tx("Integrazioni"),
          icon: "i-lucide-plug",
        },
      ]
    : []),
  ...(identity.value?.user?.isAdmin
    ? [
        {
          to: "/users",
          get label() {
            return tx("Utenti");
          },
          icon: "i-lucide-users",
        },
        {
          to: "/monitor",
          label: tx("Monitor"),
          icon: "i-lucide-activity",
        },
        {
          to: "/settings",
          get label() {
            return tx("Organizzazione");
          },
          icon: "i-lucide-settings",
        },
      ]
    : []),
  ...(!identity.value?.user?.isAdmin &&
  identity.value?.capabilities.includes("people.invite")
    ? [
        {
          to: "/invitations",
          get label() {
            return tx("Inviti");
          },
          icon: "i-lucide-mail",
        },
      ]
    : []),
]);
const settingsPage = computed(() => route.path === "/settings");
const links = computed(() =>
  settingsPage.value
    ? [
        {
          to: "/settings",
          label: tx("Profilo"),
          icon: "i-lucide-settings",
        },
        {
          to: "/settings#invitations",
          label: tx("Inviti"),
          icon: "i-lucide-mail",
        },
        {
          to: "/settings#ai-exclusions",
          label: tx("Esclusioni AI"),
          icon: "i-lucide-shield-check",
        },
        {
          to: "/settings#knowledge",
          label: tx("Knowledge"),
          icon: "i-lucide-book-open",
        },
      ]
    : project.value
      ? [
          {
            to: `/projects/${project.value.id}`,
            label: tx("Panoramica"),
            icon: "i-lucide-house",
          },
          {
            to: `/projects/${project.value.id}#repository`,
            label: tx("Repository"),
            icon: "i-lucide-git-branch",
          },
          {
            to: `/projects/${project.value.id}#ticket`,
            label: tx("Ticket"),
            icon: "i-lucide-ticket",
          },
          {
            to: `/projects/${project.value.id}#implementations`,
            label: tx("Implementazioni"),
            icon: "i-lucide-bot",
          },
          {
            to: `/projects/${project.value.id}#knowledge`,
            label: tx("Knowledge"),
            icon: "i-lucide-book-open",
          },
          {
            to: `/projects/${project.value.id}#participants`,
            label: tx("Partecipanti"),
            icon: "i-lucide-users",
          },
        ]
      : client.value
        ? [
            {
              to: `/clients/${client.value.id}`,
              label: tx("Panoramica"),
              icon: "i-lucide-file-text",
            },
            ...(!clientDetail.value?.deletedAt &&
            identity.value?.capabilities.includes("projects.view")
              ? [
                  {
                    to: `/clients/${client.value.id}#projects`,
                    label: tx("Progetti"),
                    icon: "i-lucide-folder-code",
                  },
                ]
              : []),
          ]
        : companyLinks.value,
);
function active(to: string) {
  if (project.value || client.value || settingsPage.value)
    return route.path + hash.value === to;
  return route.path === to || (to !== "/" && route.path.startsWith(to + "/"));
}
function linkTarget(to: string) {
  return project.value
    ? projectLink(
        project.value.id,
        to.includes("#") ? "#" + to.split("#")[1] : "",
      )
    : to;
}
const hasBack = computed(() =>
  Boolean(project.value || client.value || settingsPage.value),
);
const backTarget = computed(() =>
  settingsPage.value
    ? "/"
    : project.value &&
        client.value &&
        fromClient.value &&
        identity.value?.capabilities.includes("clients.view")
      ? `/clients/${client.value.id}#projects`
      : project.value
        ? "/projects"
        : "/clients",
);
const { visible: shortcutsVisible } = useAltShortcuts({
  onDigit: (index) => {
    const link = links.value[index];
    if (link) void router.push(linkTarget(link.to));
  },
  onKey: {
    Digit0: () => {
      if (hasBack.value) void router.push(backTarget.value);
    },
  },
});
</script>

<template>
  <aside
    :data-collapsed="collapsed"
    class="ds-sidebar relative flex shrink-0 flex-col ds-gap-section ds-divider-bottom ds-border ds-nav-bg ds-p-compact md:fixed md:inset-y-0 md:left-0 md:ds-layer-sticky md:ds-sidebar-width md:ds-divider-end md:ds-divider-bottom-none md:ds-p-compact"
  >
    <div class="flex shrink-0 items-center justify-between ds-gap-related">
      <AppLogo :compact="collapsed" />
      <UButton
        v-if="!collapsed"
        color="neutral"
        variant="link"
        size="xs"
        class="shrink-0 ds-type-overline"
        :aria-label="tx('Informazioni sulla versione')"
        @click="versionOpen = true"
        >v{{ config.public.version }}</UButton
      >
    </div>
    <AppModal
      v-model:open="versionOpen"
      size="sm"
      :title="tx('Versioni')"
      :description="tx('Versioni dei componenti incluse in questa build.')"
    >
      <template #body>
        <dl class="ds-stack-field">
          <div class="flex flex-wrap justify-between ds-gap-related">
            <dt>ForgIA</dt>
            <dd>{{ config.public.version }}</dd>
          </div>
          <div class="flex flex-wrap justify-between ds-gap-related">
            <dt>{{ tx("Pi (versione del progetto)") }}</dt>
            <dd>{{ config.public.piVersion }}</dd>
          </div>
          <div class="flex flex-wrap justify-between ds-gap-related">
            <dt>Nuxt</dt>
            <dd>{{ config.public.nuxtVersion }}</dd>
          </div>
          <div class="flex flex-wrap justify-between ds-gap-related">
            <dt>Node.js</dt>
            <dd>{{ config.public.nodeVersion }}</dd>
          </div>
        </dl>
        <p class="ds-mt-field ds-type-metadata ds-text-muted">
          {{
            tx(
              "Pi esegue le funzioni AI in un servizio separato. La versione installata può essere diversa.",
            )
          }}
        </p>
      </template>
    </AppModal>
    <NavigationCommandPalette :collapsed="collapsed" />
    <UButton
      v-if="hasBack"
      :to="backTarget"
      color="neutral"
      variant="ghost"
      :icon="collapsed && shortcutsVisible ? undefined : 'i-lucide-arrow-left'"
      class="justify-start"
      :title="tx('Torna indietro')"
      :aria-label="collapsed ? tx('Torna indietro') : undefined"
      aria-keyshortcuts="Alt+0"
      ><span v-if="!collapsed" class="min-w-0 flex-1 text-left">{{
        settingsPage
          ? tx("Torna indietro")
          : project
            ? fromClient && identity?.capabilities.includes("clients.view")
              ? tx("Torna al cliente")
              : tx("Torna ai progetti")
            : tx("Torna ai clienti")
      }}</span
      ><AppShortcutBadge
        label="0"
        :visible="shortcutsVisible"
        :modifier="!collapsed"
    /></UButton>
    <nav
      :aria-label="tx('Navigazione principale')"
      class="flex min-h-0 min-w-0 max-w-full ds-gap-micro overflow-x-auto md:grid md:flex-1 md:content-start md:overflow-y-auto"
    >
      <template v-for="(link, index) in links" :key="link.to">
        <div
          v-if="
            !project &&
            !client &&
            !settingsPage &&
            adminPaths.includes(link.to) &&
            !adminPaths.includes(links[index - 1]?.to || '')
          "
          role="separator"
          :aria-label="tx('Amministrazione')"
          class="shrink-0 ds-divider-start ds-border ds-pl-field md:ds-mt-field md:ds-divider-top md:ds-divider-start-none md:ds-pt-field md:ds-pl-none"
        >
          <span
            :class="
              collapsed
                ? 'sr-only'
                : 'block ds-px-related ds-pb-related ds-sidebar-section-label ds-font-medium ds-tracking-wider uppercase ds-text-muted'
            "
            >{{ tx("Amministrazione") }}</span
          >
        </div>
        <UTooltip :text="link.label" :disabled="!collapsed">
          <UButton
            :to="linkTarget(link.to)"
            :aria-label="link.label"
            :aria-current="active(link.to) ? 'page' : undefined"
            :aria-keyshortcuts="index < 9 ? `Alt+${index + 1}` : undefined"
            :icon="
              collapsed && shortcutsVisible && index < 9 ? undefined : link.icon
            "
            color="neutral"
            variant="ghost"
            :active="active(link.to)"
            class="shrink-0 justify-start"
            ><span v-if="!collapsed" class="min-w-0 flex-1 text-left">{{
              link.label
            }}</span
            ><AppShortcutBadge
              v-if="index < 9"
              :label="index + 1"
              :visible="shortcutsVisible"
              :modifier="!collapsed" /></UButton></UTooltip
      ></template>
    </nav>
    <div
      class="mt-auto flex shrink-0 flex-col ds-gap-related ds-divider-top ds-border ds-pt-field"
    >
      <UTooltip
        :text="collapsed ? tx('Espandi sidebar') : tx('Comprimi sidebar')"
        :disabled="!collapsed"
        ><UButton
          class="w-full justify-start"
          color="neutral"
          variant="ghost"
          :icon="
            collapsed ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close'
          "
          :aria-label="
            collapsed ? tx('Espandi sidebar') : tx('Comprimi sidebar')
          "
          :aria-expanded="!collapsed"
          @click="toggle"
          ><span v-if="!collapsed">{{ tx("Comprimi sidebar") }}</span></UButton
        ></UTooltip
      >
      <div class="flex ds-h-navigation-footer items-center">
        <AppAccountMenu class="w-full" />
      </div>
    </div>
  </aside>
</template>
