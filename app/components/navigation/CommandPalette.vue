<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { clientListOptions } from "~/queries/clients";
import { projectListOptions } from "~/queries/projects";

defineProps<{ collapsed?: boolean }>();

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: string;
  onSelect: () => Promise<unknown> | void;
}

const { tx } = useAppLocale();
const { identity } = useIdentity();
const { project } = useNavigationContext();
const { projectLink } = useProjectNavigation();
const { change: switchOrganization } = useOrganizationSwitch();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const router = useRouter();

const open = ref(false);
const query = ref("");
const activeIndex = ref(0);
const { value: debouncedQuery } = useDebouncedValue(query, 200);

function openPalette() {
  query.value = "";
  activeIndex.value = 0;
  open.value = true;
}

useAltShortcuts({
  onKey: {
    KeyK: () => {
      openPalette();
    },
  },
});

const canProjects = computed(
  () => open.value && !!identity.value?.capabilities.includes("projects.view"),
);
const canClients = computed(
  () => open.value && !!identity.value?.capabilities.includes("clients.view"),
);

// Request a supported page size. Limit the compact palette independently.
const resultLimit = 6;
const filters = computed(() => ({
  q: debouncedQuery.value.trim(),
  state: "active" as const,
  page: 1,
  pageSize: 10,
}));
const projectsQuery = useQuery(
  computed(() => ({
    ...projectListOptions(scope, filters.value, request),
    enabled: canProjects.value,
    placeholderData: undefined,
  })),
);

const clientsQuery = useQuery(
  computed(() => ({
    ...clientListOptions(scope, filters.value, request),
    enabled: canClients.value,
    placeholderData: undefined,
  })),
);

const sections = computed<PaletteItem[]>(() => {
  const user = identity.value?.user;
  const caps = identity.value?.capabilities ?? [];
  const items: PaletteItem[] = [
    {
      id: "nav:/",
      group: tx("Sezioni"),
      label: tx("Dashboard"),
      icon: "i-lucide-house",
      onSelect: () => router.push("/"),
    },
    ...(caps.includes("clients.view")
      ? [
          {
            id: "nav:/clients",
            group: tx("Sezioni"),
            label: tx("Clienti"),
            icon: "i-lucide-building-2",
            onSelect: () => router.push("/clients"),
          },
        ]
      : []),
    ...(caps.includes("projects.view")
      ? [
          {
            id: "nav:/projects",
            group: tx("Sezioni"),
            label: tx("Progetti"),
            icon: "i-lucide-folder-code",
            onSelect: () => router.push("/projects"),
          },
        ]
      : []),
    ...(caps.includes("integrations.view")
      ? [
          {
            id: "nav:/integrations",
            group: tx("Sezioni"),
            label: tx("Integrazioni"),
            icon: "i-lucide-plug",
            onSelect: () => router.push("/integrations"),
          },
        ]
      : []),
    ...(user?.isAdmin
      ? [
          {
            id: "nav:/users",
            group: tx("Amministrazione"),
            label: tx("Utenti e ruoli"),
            icon: "i-lucide-users",
            onSelect: () => router.push("/users"),
          },
          {
            id: "nav:/settings",
            group: tx("Amministrazione"),
            label: tx("Impostazioni"),
            icon: "i-lucide-settings",
            onSelect: () => router.push("/settings"),
          },
          {
            id: "nav:/settings#invitations",
            group: tx("Amministrazione"),
            label: tx("Inviti"),
            icon: "i-lucide-mail",
            onSelect: () => router.push("/settings#invitations"),
          },
          {
            id: "nav:/settings#knowledge",
            group: tx("Amministrazione"),
            label: tx("Knowledge"),
            icon: "i-lucide-book-open",
            onSelect: () => router.push("/settings#knowledge"),
          },
          {
            id: "nav:/settings#ai-exclusions",
            group: tx("Amministrazione"),
            label: tx("Esclusioni AI"),
            icon: "i-lucide-shield-ban",
            onSelect: () => router.push("/settings#ai-exclusions"),
          },
          {
            id: "nav:/monitor",
            group: tx("Amministrazione"),
            label: tx("Monitor"),
            icon: "i-lucide-scroll-text",
            onSelect: () => router.push("/monitor"),
          },
        ]
      : caps.includes("people.invite")
        ? [
            {
              id: "nav:/invitations",
              group: tx("Sezioni"),
              label: tx("Inviti"),
              icon: "i-lucide-mail",
              onSelect: () => router.push("/invitations"),
            },
          ]
        : []),
    {
      id: "nav:/profile",
      group: tx("Account"),
      label: tx("Profilo"),
      icon: "i-lucide-user",
      onSelect: () => router.push("/profile"),
    },
    {
      id: "nav:/security",
      group: tx("Account"),
      label: tx("Sicurezza"),
      icon: "i-lucide-shield-check",
      onSelect: () => router.push("/security"),
    },
  ];

  if (project.value) {
    const p = project.value;
    items.unshift(
      {
        id: `proj-sec:${p.id}:repo`,
        group: p.name,
        label: tx("Repository"),
        icon: "i-lucide-git-branch",
        onSelect: () => router.push(projectLink(p.id, "#repository")),
      },
      {
        id: `proj-sec:${p.id}:ticket`,
        group: p.name,
        label: tx("Ticket"),
        icon: "i-lucide-ticket",
        onSelect: () => router.push(projectLink(p.id, "#ticket")),
      },
      {
        id: `proj-sec:${p.id}:implementations`,
        group: p.name,
        label: tx("Implementazioni"),
        icon: "i-lucide-bot",
        onSelect: () => router.push(projectLink(p.id, "#implementations")),
      },
      {
        id: `proj-sec:${p.id}:knowledge`,
        group: p.name,
        label: tx("Knowledge"),
        icon: "i-lucide-book-open",
        onSelect: () => router.push(projectLink(p.id, "#knowledge")),
      },
      {
        id: `proj-sec:${p.id}:partecipanti`,
        group: p.name,
        label: tx("Partecipanti"),
        icon: "i-lucide-users",
        onSelect: () => router.push(projectLink(p.id, "#participants")),
      },
    );
  }
  return items;
});

const items = computed<PaletteItem[]>(() => {
  const needle = query.value.trim().toLowerCase();
  const matches = (text: string) =>
    !needle || text.toLowerCase().includes(needle);

  // Enter must never activate a result from the previous search.
  const current = filters.value.q === query.value.trim();
  const projectItems: PaletteItem[] = (
    (current && canProjects.value
      ? projectsQuery.data.value?.items
      : undefined) ?? []
  )
    .slice(0, resultLimit)
    .map((item) => ({
      id: `project:${item.id}`,
      group: tx("Progetti"),
      label: item.name,
      hint: item.clientName,
      icon: "i-lucide-folder-code",
      onSelect: () => router.push(`/projects/${item.id}`),
    }));

  const clientItems: PaletteItem[] = (
    (current && canClients.value
      ? clientsQuery.data.value?.items
      : undefined) ?? []
  )
    .slice(0, resultLimit)
    .map((item) => ({
      id: `client:${item.id}`,
      group: tx("Clienti"),
      label: item.name,
      icon: "i-lucide-building-2",
      onSelect: () => router.push(`/clients/${item.id}`),
    }));

  const companyItems: PaletteItem[] = (identity.value?.organizations ?? [])
    .filter((company) => matches(company.name))
    .map((company) => ({
      id: `company:${company.id}`,
      group: tx("Organizzazioni"),
      label: company.name,
      hint:
        company.id === identity.value?.organizationId
          ? tx("Organizzazione attuale")
          : undefined,
      icon: "i-lucide-briefcase",
      onSelect: () => switchOrganization(company.id),
    }));

  const sectionItems = sections.value.filter(
    (item) => matches(item.label) || matches(item.group),
  );

  return [
    ...projectItems,
    ...clientItems,
    ...sectionItems,
    ...(needle ? companyItems : []),
  ];
});

watch(items, (list) => {
  if (activeIndex.value >= list.length) activeIndex.value = 0;
});

async function runItem(item: PaletteItem) {
  open.value = false;
  await item.onSelect();
}

function onSearchKeyDown(event: KeyboardEvent) {
  const list = items.value;
  if (!list.length) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    activeIndex.value = (activeIndex.value + 1) % list.length;
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    activeIndex.value = (activeIndex.value - 1 + list.length) % list.length;
  } else if (event.key === "Enter") {
    event.preventDefault();
    const target = list[activeIndex.value];
    if (target) void runItem(target);
  }
}

const loading = computed(
  () => projectsQuery.isFetching.value || clientsQuery.isFetching.value,
);
</script>

<template>
  <UTooltip :text="tx('Ricerca rapida')" :disabled="!collapsed">
    <UButton
      color="neutral"
      variant="outline"
      size="sm"
      icon="i-lucide-search"
      block
      class="justify-start"
      :aria-label="tx('Ricerca rapida')"
      @click="openPalette"
    >
      <span v-if="!collapsed" class="min-w-0 flex-1 text-left ds-text-muted">{{
        tx("Cerca…")
      }}</span>
      <AppShortcutBadge v-if="!collapsed" label="K" :visible="true" modifier />
    </UButton>
  </UTooltip>

  <AppModal
    v-model:open="open"
    size="md"
    :title="tx('Ricerca rapida')"
    :description="tx('Passa rapidamente a progetti, clienti o sezioni.')"
  >
    <template #body>
      <div class="ds-stack-field" @keydown="onSearchKeyDown">
        <AppInput
          v-model="query"
          icon="i-lucide-search"
          :placeholder="tx('Cerca progetti, clienti o sezioni…')"
          :loading="loading"
          autofocus
          class="w-full"
        />
        <div
          v-if="items.length"
          role="listbox"
          :aria-label="tx('Risultati ricerca rapida')"
          class="ds-palette-list ds-stack-micro"
        >
          <UButton
            v-for="(item, index) in items"
            :key="item.id"
            role="option"
            :aria-selected="index === activeIndex"
            :color="index === activeIndex ? 'primary' : 'neutral'"
            :variant="index === activeIndex ? 'soft' : 'ghost'"
            :icon="item.icon"
            block
            class="justify-start"
            @mouseenter="activeIndex = index"
            @click="runItem(item)"
          >
            <span class="min-w-0 flex-1 truncate text-left">{{
              item.label
            }}</span>
            <span class="ds-type-metadata ds-text-muted shrink-0">{{
              item.hint ? `${item.group} · ${item.hint}` : item.group
            }}</span>
          </UButton>
        </div>
        <p v-else class="ds-type-body ds-text-muted">
          {{ tx("Nessun risultato trovato.") }}
        </p>
      </div>
    </template>
  </AppModal>
</template>
