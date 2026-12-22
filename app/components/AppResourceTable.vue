<script setup lang="ts">
import type { TableColumn } from "@nuxt/ui";
interface Resource {
  id: string;
  name: string;
  description?: string;
  clientName?: string;
  clientId?: string;
  hasPhoto?: boolean;
  revision?: number;
  projectCount?: number | null;
}
const hydrationReady = useHydrationReady();
const props = withDefaults(
  defineProps<{
    data: Resource[];
    loading?: boolean;
    kind: "clients" | "projects";
    showProjectCount?: boolean;
    projectFromClient?: boolean;
    view?: "table" | "cards";
    allowFavorite?: boolean;
  }>(),
  {
    allowFavorite: true,
  },
);
const emit = defineEmits<{ projects: [client: Resource] }>();
const { tx } = useAppLocale();
const { identity } = useIdentity();
const { projectLink } = useProjectNavigation();
const path = computed(
  () => ({ clients: "/clients", projects: "/projects" })[props.kind],
);
const columns = computed<TableColumn<Resource>[]>(() => [
  {
    accessorKey: "name",
    header: tx("Nome"),
    meta: {
      class: {
        th:
          props.kind === "clients"
            ? props.showProjectCount
              ? "ds-column-name"
              : "ds-column-name-wide"
            : "ds-column-name",
      },
    },
  },
  {
    accessorKey: "description",
    header: tx("Descrizione"),
    meta: {
      class: {
        th:
          props.kind === "clients"
            ? props.showProjectCount
              ? "ds-column-description"
              : "ds-column-description-wide"
            : "ds-column-description",
      },
    },
  },
  ...(props.kind === "projects"
    ? [
        {
          accessorKey: "clientName",
          header: tx("Cliente"),
          meta: { class: { th: "ds-column-count" } },
        },
      ]
    : []),
  ...(props.kind === "clients" && props.showProjectCount
    ? [
        {
          accessorKey: "projectCount",
          header: tx("Progetti"),
          meta: { class: { th: "ds-column-count" } },
        },
      ]
    : []),
  {
    id: "actions",
    header: tx("Azioni"),
    meta: { class: { th: "ds-column-count" } },
  },
]);
</script>
<template>
  <div
    v-if="view === 'cards'"
    class="grid grid-cols-1 ds-gap-field sm:grid-cols-2 lg:grid-cols-3"
    :aria-label="
      kind === 'clients' ? tx('Elenco clienti') : tx('Elenco progetti')
    "
  >
    <p v-if="!data.length" class="ds-text-muted">{{ tx("Nessun dato") }}</p>
    <AppSection
      v-for="item in data"
      :key="item.id"
      variant="framed"
      class="ds-stack-field min-w-0"
    >
      <div class="flex items-center ds-gap-compact min-w-0">
        <ClientsPhoto
          v-if="kind === 'clients'"
          :id="item.id"
          :name="item.name"
          :has-photo="item.hasPhoto || false"
          :revision="item.revision || 0"
        />
        <NuxtLink
          :to="
            kind === 'projects'
              ? projectLink(item.id, '', !!projectFromClient)
              : `${path}/${item.id}`
          "
          class="ds-link ds-font-medium ds-text-primary break-words"
          >{{ item.name }}</NuxtLink
        >
        <AppFavoriteButton
          v-if="allowFavorite"
          :type="kind === 'clients' ? 'client' : 'project'"
          :id="item.id"
          :name="item.name"
          size="xs"
          class="ml-auto shrink-0"
        />
      </div>
      <p
        v-if="kind === 'projects' && item.clientName"
        class="ds-type-metadata ds-text-muted"
      >
        {{ item.clientName }}
      </p>
      <AppInlineLink
        v-if="
          kind === 'clients' && showProjectCount && item.projectCount != null
        "
        :aria-label="`${tx('Progetti')} · ${item.name}: ${item.projectCount}`"
        :disabled="!hydrationReady"
        @click="emit('projects', item)"
        >{{ tx("Progetti") }}: {{ item.projectCount }}</AppInlineLink
      >
    </AppSection>
  </div>
  <AppDataTable
    v-else
    fixed
    :search="false"
    :paginate="false"
    :loading="loading"
    :data="data"
    :columns="columns"
    :caption="kind === 'clients' ? tx('Elenco clienti') : tx('Elenco progetti')"
    :aria-label="
      kind === 'clients' ? tx('Elenco clienti') : tx('Elenco progetti')
    "
    class="min-w-0 w-full"
  >
    <template #name-cell="{ row }"
      ><div class="flex items-center ds-gap-compact">
        <ClientsPhoto
          v-if="kind === 'clients'"
          :id="row.original.id"
          :name="row.original.name"
          :has-photo="row.original.hasPhoto || false"
          :revision="row.original.revision || 0"
        /><NuxtLink
          :to="
            kind === 'projects'
              ? projectLink(row.original.id, '', !!projectFromClient)
              : `${path}/${row.original.id}`
          "
          class="ds-link ds-font-medium ds-text-primary"
          >{{ row.original.name }}</NuxtLink
        >
      </div></template
    >
    <template #clientName-cell="{ row }">
      <AppInlineLink
        v-if="
          row.original.clientId &&
          identity?.capabilities.includes('clients.view')
        "
        :to="`/clients/${row.original.clientId}`"
        tone="link"
        class="text-left whitespace-normal"
        >{{ row.original.clientName }}</AppInlineLink
      >
      <span v-else>{{ row.original.clientName }}</span>
    </template>
    <template #description-cell="{ row }">
      <span :class="kind === 'clients' ? 'ds-clamp-2' : undefined">{{
        row.original.description
      }}</span>
    </template>
    <template #actions-cell="{ row }">
      <AppFavoriteButton
        v-if="allowFavorite"
        :type="kind === 'clients' ? 'client' : 'project'"
        :id="row.original.id"
        :name="row.original.name"
        size="xs"
      />
    </template>
    <template #projectCount-cell="{ row }">
      <AppInlineLink
        v-if="row.original.projectCount != null"
        :aria-label="`${tx('Progetti')} · ${row.original.name}: ${row.original.projectCount}`"
        :disabled="!hydrationReady"
        @click="emit('projects', row.original)"
        >{{ row.original.projectCount }}</AppInlineLink
      >
      <span v-else aria-hidden="true">—</span>
    </template>
  </AppDataTable>
</template>
