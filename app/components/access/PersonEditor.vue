<script setup lang="ts">
import type {
  RoleAssignments,
  RoleAssignmentsInput,
} from "#shared/types/assignments";
import { roleAssignmentsSchema } from "#shared/schemas/assignments";
import { systemRoleCatalog } from "#shared/access/system-roles";
const { tx, localizedSchema } = useAppLocale();
const props = defineProps<{
  data: RoleAssignments;
  busy: boolean;
  error: string;
}>();
const emit = defineEmits<{ save: [input: RoleAssignmentsInput]; cancel: [] }>();
const state = reactive<RoleAssignmentsInput>(
  structuredClone(toRaw(props.data.assignments)),
);
const selectedRoles = ref([
  ...(state.installationAdmin ? ["installation"] : []),
  ...(state.companyAdmin ? ["company"] : []),
  ...(state.clientIds.length ? ["client"] : []),
  ...(state.projectAdminIds.length ? ["project-admin"] : []),
  ...(state.projectParticipantIds.length ? ["participant"] : []),
]);
const roleItems = computed(() =>
  systemRoleCatalog.map((role) => ({
    label: tx(role.name),
    value:
      role.id === "system-project-admin"
        ? "project-admin"
        : role.id === "system-participant"
          ? "participant"
          : role.scope,
    disabled:
      role.scope === "installation" && !props.data.canAssignInstallation,
  })),
);
const confirming = ref(false);
watch(selectedRoles, (values) => {
  state.installationAdmin = values.includes("installation");
  state.companyAdmin = values.includes("company");
  if (!values.includes("client")) state.clientIds = [];
  if (!values.includes("project-admin")) state.projectAdminIds = [];
  if (!values.includes("participant")) state.projectParticipantIds = [];
});
const missingScope = computed(
  () =>
    (selectedRoles.value.includes("client") && !state.clientIds.length) ||
    (selectedRoles.value.includes("project-admin") &&
      !state.projectAdminIds.length) ||
    (selectedRoles.value.includes("participant") &&
      !state.projectParticipantIds.length),
);
function projectItems(excluded: string[]) {
  return props.data.projects
    .filter((project) => !excluded.includes(project.id))
    .map((project) => ({
      label: `${project.clientName} · ${project.name}`,
      value: project.id,
      disabled:
        project.state === "trash" &&
        ![
          ...props.data.assignments.projectAdminIds,
          ...props.data.assignments.projectParticipantIds,
        ].includes(project.id),
    }));
}
function save() {
  emit("save", roleAssignmentsSchema.parse(state));
}
</script>
<template>
  <UForm
    :schema="localizedSchema(roleAssignmentsSchema)"
    :state="state"
    class="ds-stack-section"
    @submit="confirming = true"
  >
    <UFormField :label="tx('Ruoli assegnati')">
      <AppSelectMenu
        v-model="selectedRoles"
        multiple
        :items="roleItems"
        value-key="value"
        :aria-label="tx('Ruoli assegnati')"
        :placeholder="tx('Seleziona ruoli')"
        :disabled="busy"
        class="w-full"
      />
    </UFormField>
    <UFormField
      v-if="selectedRoles.includes('client')"
      :label="tx('Clienti gestiti')"
      name="clientIds"
    >
      <AppSelectMenu
        v-model="state.clientIds"
        multiple
        :items="
          data.clients.map((client) => ({
            label: client.name,
            value: client.id,
            disabled:
              client.deleted && !data.assignments.clientIds.includes(client.id),
          }))
        "
        value-key="value"
        :aria-label="tx('Clienti gestiti')"
        :placeholder="tx('Seleziona clienti')"
        :disabled="busy"
        class="w-full"
      />
    </UFormField>
    <UFormField
      v-if="selectedRoles.includes('project-admin')"
      :label="tx('Progetti amministrati')"
      name="projectAdminIds"
    >
      <AppSelectMenu
        v-model="state.projectAdminIds"
        multiple
        :items="projectItems(state.projectParticipantIds)"
        value-key="value"
        :aria-label="tx('Progetti amministrati')"
        :placeholder="tx('Seleziona progetti')"
        :disabled="busy"
        class="w-full"
      />
    </UFormField>
    <UFormField
      v-if="selectedRoles.includes('participant')"
      :label="tx('Progetti in sola lettura')"
      name="projectParticipantIds"
    >
      <AppSelectMenu
        v-model="state.projectParticipantIds"
        multiple
        :items="projectItems(state.projectAdminIds)"
        value-key="value"
        :aria-label="tx('Progetti in sola lettura')"
        :placeholder="tx('Seleziona progetti')"
        :disabled="busy"
        class="w-full"
      />
    </UFormField>
    <AppNotice color="error" :description="error" />
    <AppFormActions>
      <UButton type="submit" :loading="busy" :disabled="missingScope">{{
        tx("Salva ruoli")
      }}</UButton>
      <UButton
        color="neutral"
        variant="outline"
        :disabled="busy"
        @click="emit('cancel')"
        >{{ tx("Annulla") }}</UButton
      >
    </AppFormActions>
  </UForm>
  <AppConfirmModal
    v-model:open="confirming"
    title="Confermare le modifiche ai ruoli?"
    confirm-label="Conferma modifica"
    cancel-label="Annulla"
    :busy="busy"
    :error="error"
    @confirm="save"
  />
</template>
