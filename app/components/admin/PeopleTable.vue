<script setup lang="ts">
const { tx } = useAppLocale();
import type { TableColumn } from "@nuxt/ui";
import type { Person } from "#shared/types/identity";
import type { AccessOverview } from "#shared/types/access";
import { personRoleLabel } from "~/utils/roles";
const props = defineProps<{
  people: Person[];
  viewerId: string;
  access: AccessOverview;
  searchQuery: string;
  loading?: boolean;
  view?: "table" | "cards";
}>();
defineEmits<{
  permissions: [id: string];
  impersonate: [id: string];
  recover: [id: string];
  remove: [id: string];
}>();
const { identity } = useIdentity();
const hydrationReady = useHydrationReady();
function roleNames(person: Person) {
  const labels =
    props.access.people.find((item) => item.id === person.id)?.roleLabels ?? [];
  return labels.length
    ? labels.map((label) => tx(label)).join(" · ")
    : personRoleLabel(person, []);
}
const personLabel = (person: Person) => `${person.name} ${person.email}`;
const mfaLabel = (person: Person) =>
  person.twoFactorEnabled ? tx("Attiva") : tx("Da configurare");
const cards = computed(() => {
  const query = props.searchQuery.trim().toLocaleLowerCase();
  if (!query) return props.people;
  return props.people.filter((person) =>
    [personLabel, roleNames, mfaLabel].some((label) =>
      label(person).toLocaleLowerCase().includes(query),
    ),
  );
});
const columns: TableColumn<Person>[] = [
  {
    id: "name",
    accessorFn: personLabel,
    get header() {
      return tx("Persona");
    },
  },
  {
    id: "isAdmin",
    accessorFn: roleNames,
    get header() {
      return tx("Ruoli");
    },
  },
  {
    id: "twoFactorEnabled",
    accessorFn: mfaLabel,
    get header() {
      return tx("MFA");
    },
  },
  {
    id: "actions",
    get header() {
      return tx("Azioni");
    },
  },
];
</script>

<template>
  <div class="min-w-0 ds-stack-section">
    <div
      v-if="view === 'cards'"
      class="grid grid-cols-1 ds-gap-field sm:grid-cols-2 lg:grid-cols-3"
      :aria-label="tx('Utenti')"
    >
      <p v-if="!cards.length" class="ds-text-muted">
        {{ tx("Nessuna persona corrisponde alla ricerca.") }}
      </p>
      <AppSection
        v-for="person in cards"
        :key="person.id"
        variant="framed"
        class="ds-stack-field min-w-0"
      >
        <div class="flex items-center ds-gap-compact min-w-0">
          <UAvatar :alt="person.name" size="sm" />
          <div class="min-w-0">
            <p class="ds-font-medium break-words">
              {{ person.name }}
              <span
                v-if="person.id === viewerId"
                class="ds-ml-micro ds-type-metadata ds-text-link"
                >{{ tx("Tu") }}</span
              >
            </p>
            <p class="ds-mt-micro ds-type-metadata ds-text-muted break-all">
              {{ person.email }}
            </p>
          </div>
        </div>
        <div class="flex flex-wrap items-center ds-gap-related">
          <UBadge
            :color="person.isAdmin ? 'primary' : 'neutral'"
            variant="subtle"
            >{{ roleNames(person) }}</UBadge
          >
          <AppStatusBadge
            :icon="
              person.twoFactorEnabled
                ? 'i-lucide-shield-check'
                : 'i-lucide-shield-alert'
            "
            :status="person.twoFactorEnabled ? 'success' : 'warning'"
          >
            {{ mfaLabel(person) }}
          </AppStatusBadge>
        </div>
        <div class="flex flex-wrap items-center ds-gap-related">
          <AppIconAction
            :disabled="!hydrationReady"
            icon="i-lucide-key-round"
            @click="$emit('permissions', person.id)"
            >{{ tx("Ruoli") }}</AppIconAction
          >
          <AppIconAction
            :disabled="!hydrationReady"
            v-if="
              person.id !== viewerId &&
              (!person.isInstallationAdmin ||
                identity?.user?.isInstallationAdmin)
            "
            icon="i-lucide-eye"
            @click="$emit('impersonate', person.id)"
            >{{ tx("Impersona") }}</AppIconAction
          >
          <AppIconAction
            :disabled="!hydrationReady"
            v-if="
              person.id !== viewerId &&
              (!person.isInstallationAdmin ||
                identity?.user?.isInstallationAdmin)
            "
            icon="i-lucide-life-buoy"
            @click="$emit('recover', person.id)"
            >{{ tx("Recupero accesso") }}</AppIconAction
          >
          <AppIconAction
            :disabled="!hydrationReady"
            v-if="
              person.id !== viewerId &&
              (!person.isInstallationAdmin ||
                identity?.user?.isInstallationAdmin)
            "
            icon="i-lucide-trash-2"
            @click="$emit('remove', person.id)"
            >{{ tx("Rimuovi utente") }}</AppIconAction
          >
        </div>
      </AppSection>
    </div>
    <AppDataTable
      v-else
      :caption="tx('Utenti')"
      :search="false"
      :search-query="searchQuery"
      :data="people"
      :loading="loading"
      :columns="columns"
      class="max-w-full"
      :empty="tx('Nessuna persona corrisponde alla ricerca.')"
    >
      <template #name-cell="{ row }">
        <div class="flex items-center ds-gap-compact">
          <UAvatar :alt="row.original.name" size="sm" />
          <div>
            <p class="ds-font-medium">
              {{ row.original.name }}
              <span
                v-if="row.original.id === viewerId"
                class="ds-ml-micro ds-type-metadata ds-text-link"
              >
                {{ tx("Tu") }}
              </span>
            </p>
            <p class="ds-mt-micro ds-type-metadata ds-text-muted">
              {{ row.original.email }}
            </p>
          </div>
        </div>
      </template>
      <template #isAdmin-cell="{ row }"
        ><UBadge
          :color="row.original.isAdmin ? 'primary' : 'neutral'"
          variant="subtle"
          >{{ roleNames(row.original) }}</UBadge
        ></template
      >
      <template #twoFactorEnabled-cell="{ row }">
        <AppStatusBadge
          :icon="
            row.original.twoFactorEnabled
              ? 'i-lucide-shield-check'
              : 'i-lucide-shield-alert'
          "
          :status="row.original.twoFactorEnabled ? 'success' : 'warning'"
        >
          {{ mfaLabel(row.original) }}
        </AppStatusBadge>
      </template>
      <template #actions-cell="{ row }"
        ><div class="flex items-center ds-gap-related">
          <AppIconAction
            :disabled="!hydrationReady"
            icon="i-lucide-key-round"
            @click="$emit('permissions', row.original.id)"
            >{{ tx("Ruoli") }}</AppIconAction
          >
          <AppIconAction
            :disabled="!hydrationReady"
            v-if="
              row.original.id !== viewerId &&
              (!row.original.isInstallationAdmin ||
                identity?.user?.isInstallationAdmin)
            "
            icon="i-lucide-eye"
            @click="$emit('impersonate', row.original.id)"
            >{{ tx("Impersona") }}</AppIconAction
          >
          <AppIconAction
            :disabled="!hydrationReady"
            v-if="
              row.original.id !== viewerId &&
              (!row.original.isInstallationAdmin ||
                identity?.user?.isInstallationAdmin)
            "
            icon="i-lucide-life-buoy"
            @click="$emit('recover', row.original.id)"
            >{{ tx("Recupero accesso") }}</AppIconAction
          >
          <AppIconAction
            :disabled="!hydrationReady"
            v-if="
              row.original.id !== viewerId &&
              (!row.original.isInstallationAdmin ||
                identity?.user?.isInstallationAdmin)
            "
            icon="i-lucide-trash-2"
            @click="$emit('remove', row.original.id)"
            >{{ tx("Rimuovi utente") }}</AppIconAction
          >
        </div></template
      >
    </AppDataTable>
  </div>
</template>
