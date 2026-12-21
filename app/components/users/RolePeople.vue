<script setup lang="ts">
import type { RoleReference } from "#shared/types/users";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{ role: RoleReference }>();
const { tx } = useAppLocale();
const { identity } = useIdentity();
const impersonation = useImpersonation();
function canImpersonate(person: { id: string; isInstallationAdmin: boolean }) {
  return (
    person.id !== identity.value?.user?.id &&
    (!person.isInstallationAdmin ||
      Boolean(identity.value?.user?.isInstallationAdmin))
  );
}
const { data, error, isFetching, refetch } = useRolePeople(
  toRef(props, "role"),
);
const people = computed(() =>
  (data.value?.items ?? []).map((person) => ({
    ...person,
    clientNames: (person.clients ?? []).map((client) => client.name).join(", "),
    projectNames: person.projects
      .map((project) => `${project.clientName} · ${project.name}`)
      .join(", "),
  })),
);
const columns = computed(() => [
  { accessorKey: "name", header: tx("Persona") },
  { accessorKey: "email", header: tx("Email") },
  ...(props.role.scope === "project"
    ? [{ accessorKey: "projectNames", header: tx("Progetti") }]
    : []),
  ...(props.role.scope === "client"
    ? [{ accessorKey: "clientNames", header: tx("Clienti") }]
    : []),
  { id: "actions", header: tx("Azioni") },
]);
</script>
<template>
  <div class="min-w-0 ds-stack-section">
    <AppNotice
      v-if="error"
      :trigger="error"
      color="error"
      :title="formatActionError(error)"
      :actions="[
        { label: tx('Riprova caricamento'), onClick: () => refetch() },
      ]"
    />
    <UButton
      v-if="
        !identity?.preview &&
        (role.scope !== 'installation' || identity?.user?.isInstallationAdmin)
      "
      icon="i-lucide-eye"
      color="neutral"
      variant="outline"
      :loading="impersonation.busy.value"
      @click="impersonation.startRole(role.scope, role.id)"
      >{{ tx("Anteprima ruolo") }}</UButton
    >
    <AppDataTable
      :data="people"
      :columns="columns"
      :loading="isFetching"
      :caption="tx('Utenti con questo ruolo')"
      search-align="start"
    >
      <template #actions-cell="{ row }">
        <AppIconAction
          v-if="canImpersonate(row.original)"
          icon="i-lucide-eye"
          :disabled="impersonation.busy.value"
          @click="impersonation.start(row.original.id)"
          >{{ tx("Impersona") }}</AppIconAction
        >
      </template>
      <template #projectNames-cell="{ row }">
        <ul class="ds-stack-related">
          <li v-for="project in row.original.projects" :key="project.id">
            <NuxtLink
              :to="`/projects/${project.id}`"
              class="ds-link ds-text-link"
              >{{ project.clientName }} · {{ project.name }}</NuxtLink
            >
            <span
              v-if="!project.participating"
              class="block ds-type-metadata ds-text-muted"
              >{{ tx("Partecipazione assente") }}</span
            >
          </li>
        </ul>
      </template>
    </AppDataTable>
  </div>
</template>
