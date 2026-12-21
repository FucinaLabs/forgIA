<script setup lang="ts">
const request = useOrganizationFetch();
const { tx, localizedSchema } = useAppLocale();
import { projectLookupSchema } from "#shared/schemas/projects";
import type { ProjectPerson, ProjectRecord } from "#shared/types/projects";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{ project: ProjectRecord }>();
const id = computed(() => props.project.id);
const { identity } = useIdentity();
const { data, error, refetch } = useProjectResource(id, "participants");
const command = useProjectCommand(id);
const lookup = useAction();
const state = reactive({ email: "" });
const found = ref<{
  id: string;
  name: string;
  email: string;
  excluded: boolean;
} | null>(null);
const searched = ref(false);
const addingPerson = ref(false);
defineExpose({
  openAdd: () => {
    found.value = null;
    searched.value = false;
    addingPerson.value = true;
  },
});
const editable = computed(() => props.project.state !== "archived");
const manages = computed(() =>
  props.project.capabilities.includes("project.participants.manage"),
);
const statusFilter = ref<"all" | "active" | "excluded">("all");
const roleFilter = ref<"all" | "admin" | "client-manager" | "participant">(
  "all",
);
function personRole(person: ProjectPerson) {
  return tx(
    person.isInstallationAdmin
      ? "Amministratore di ForgIA"
      : "Amministratore dell’organizzazione",
  );
}
function personRoleFilter(person: ProjectPerson) {
  if (person.isGlobalAdmin || person.isProjectAdmin) return "admin";
  if (person.isClientManager) return "client-manager";
  return "participant";
}
const filteredPeople = computed(() =>
  (data.value?.people || []).filter((person) => {
    const matchesStatus =
      statusFilter.value === "all" ||
      (statusFilter.value === "excluded" ? person.excluded : !person.excluded);
    const matchesRole =
      roleFilter.value === "all" ||
      personRoleFilter(person) === roleFilter.value;
    return matchesStatus && matchesRole;
  }),
);
const statusFilterOptions = computed(() => [
  { label: tx("Tutti"), value: "all" as const },
  { label: tx("Attivi"), value: "active" as const },
  { label: tx("Esclusi"), value: "excluded" as const },
]);
const roleFilterOptions = computed(() => [
  { label: tx("Tutti"), value: "all" as const },
  { label: tx("Amministratore"), value: "admin" as const },
  { label: tx("Gestore cliente"), value: "client-manager" as const },
  { label: tx("Partecipante"), value: "participant" as const },
]);
type Action = {
  kind: "exclude" | "readmit" | "admin";
  person: Pick<ProjectPerson, "id" | "name">;
  revision: number;
  isProjectAdmin?: boolean;
};
const action = ref<Action | null>(null);
const title = computed(() =>
  action.value?.kind === "exclude"
    ? tx("Escludi dal progetto")
    : action.value?.kind === "readmit"
      ? tx("Riammetti nel progetto")
      : action.value?.isProjectAdmin
        ? tx("Nomina amministratore del progetto")
        : tx("Revoca amministratore del progetto"),
);
watch(
  () => state.email,
  () => {
    found.value = null;
    searched.value = false;
    lookup.error.value = "";
  },
);
async function search() {
  const email = state.email;
  searched.value = false;
  found.value = null;
  const result = await lookup.run(() =>
    request<{ person: typeof found.value }>(
      `/api/projects/${encodeURIComponent(id.value)}/people/lookup`,
      { method: "POST", body: projectLookupSchema.parse(state), retry: 0 },
    ),
  );
  if (result && addingPerson.value && state.email === email) {
    searched.value = true;
    found.value = result.person;
  }
}
function confirm(
  kind: Action["kind"],
  person: Pick<ProjectPerson, "id" | "name">,
  isProjectAdmin?: boolean,
) {
  if (!data.value) return;
  command.reset();
  action.value = {
    kind,
    person,
    isProjectAdmin,
    revision:
      kind === "admin" ? props.project.accessRevision : data.value.revision,
  };
}
async function add() {
  if (!found.value || !data.value) return;
  if (found.value.excluded) {
    confirm("readmit", found.value);
    return;
  }
  try {
    await command.mutateAsync({
      kind: "person",
      action: "add",
      input: {
        revision: data.value.revision,
        personId: found.value.id,
        confirmReadmission: false,
      },
    });
    found.value = null;
    searched.value = false;
    addingPerson.value = false;
  } catch {
    /* Display the error and retain the search. */
  }
}
async function runAction() {
  if (!action.value) return;
  const value = action.value;
  try {
    if (value.kind === "admin")
      await command.mutateAsync({
        kind: "admin",
        input: {
          revision: value.revision,
          personId: value.person.id,
          isProjectAdmin: !!value.isProjectAdmin,
        },
      });
    else
      await command.mutateAsync({
        kind: "person",
        action: value.kind === "exclude" ? "exclude" : "add",
        input: {
          revision: value.revision,
          personId: value.person.id,
          confirmReadmission: value.kind === "readmit",
        },
      });
    action.value = null;
    found.value = null;
    searched.value = false;
    addingPerson.value = false;
  } catch {
    /* Keep the confirmation open. */
  }
}
</script>
<template>
  <div class="min-w-0 ds-stack-section">
    <AppNotice
      v-if="error"
      :trigger="error"
      :title="tx('Impossibile caricare i partecipanti.')"
      color="error"
      class="ds-mt-field"
      :actions="[
        { label: tx('Riprova caricamento'), onClick: () => refetch() },
      ]"
    />
    <template v-if="data">
      <AppSection variant="framed" class="ds-stack-field">
        <AppDataTable
          :data="filteredPeople"
          :columns="[
            { accessorKey: 'name', header: tx('Persona') },
            { accessorKey: 'email', header: tx('Email') },
            {
              id: 'details',
              header: tx('Ruolo'),
              accessorFn: (record) =>
                record.excluded
                  ? tx('Escluso')
                  : record.isGlobalAdmin
                    ? personRole(record)
                    : record.isProjectAdmin
                      ? tx('Amministratore del progetto')
                      : record.isClientManager
                        ? tx('Gestore cliente')
                        : tx('Partecipante'),
            },
            { id: 'actions', header: tx('Azioni') },
          ]"
          :aria-label="tx('Persone del progetto')"
          ><template #filters
            ><AppSelectMenu
              v-model="statusFilter"
              :filter-label="tx('Stato')"
              :items="statusFilterOptions"
              :aria-label="tx('Stato')"
              class="w-full sm:w-fit sm:ds-max-w-filter"
            /><AppSelectMenu
              v-model="roleFilter"
              :filter-label="tx('Ruolo')"
              :items="roleFilterOptions"
              :aria-label="tx('Ruolo')"
              class="w-full sm:w-fit sm:ds-max-w-filter"
            /> </template
          ><template #details-cell="{ row: { original: person } }"
            ><div class="min-w-0">
              <p class="ds-mt-related ds-type-body ds-text-muted">
                {{
                  person.excluded
                    ? tx("Escluso")
                    : person.isGlobalAdmin
                      ? personRole(person)
                      : person.isProjectAdmin
                        ? tx("Amministratore del progetto")
                        : person.isClientManager
                          ? tx("Gestore cliente")
                          : tx("Partecipante")
                }}
              </p>
            </div></template
          ><template #actions-cell="{ row: { original: person } }"
            ><div v-if="editable" class="flex flex-wrap ds-gap-related">
              <AppIconAction
                icon="i-lucide-user-minus"
                v-if="
                  manages &&
                  !person.excluded &&
                  person.id !== identity?.user?.id &&
                  !person.isGlobalAdmin &&
                  true
                "
                color="neutral"
                variant="outline"
                :aria-label="
                  tx('Escludi {value0} dal progetto', { value0: person.name })
                "
                @click="confirm('exclude', person)"
              >
                {{ tx("Escludi") }}
              </AppIconAction>
              <AppIconAction
                icon="i-lucide-user-plus"
                v-if="manages && person.excluded"
                color="neutral"
                variant="outline"
                :aria-label="
                  tx('Riammetti {value0} nel progetto', { value0: person.name })
                "
                @click="confirm('readmit', person)"
              >
                {{ tx("Riammetti") }}
              </AppIconAction>
              <AppIconAction
                icon="i-lucide-shield"
                v-if="
                  manages &&
                  !person.isGlobalAdmin &&
                  !person.excluded &&
                  (person.isProjectAdmin || person.direct)
                "
                color="neutral"
                variant="outline"
                :aria-label="`${person.isProjectAdmin ? tx('Revoca') : tx('Nomina')} amministratore ${person.name}`"
                @click="confirm('admin', person, !person.isProjectAdmin)"
                >{{
                  person.isProjectAdmin
                    ? tx("Revoca amministratore")
                    : tx("Nomina amministratore")
                }}</AppIconAction
              >
            </div></template
          ></AppDataTable
        >
      </AppSection>
    </template>
    <AppNotice
      color="error"
      v-if="!action"
      class="ds-mt-field"
      :description="
        command.error.value ? formatActionError(command.error.value) : ''
      "
    />
    <AppModal
      :open="addingPerson"
      :title="tx('Aggiungi partecipante')"
      :busy="command.isPending.value"
      @update:open="
        (val) => {
          addingPerson = val;
          if (!val) {
            state.email = '';
            command.reset();
          }
        }
      "
      ><template #body>
        <template v-if="editable && manages">
          <UForm
            :state="state"
            :schema="localizedSchema(projectLookupSchema)"
            class="ds-mt-group"
            @submit="search"
          >
            <UFormField
              name="email"
              :label="tx('Email della persona')"
              class="w-full min-w-0 sm:flex-1"
              ><div
                class="flex flex-col items-start ds-gap-compact sm:flex-row"
              >
                <AppInput
                  v-model="state.email"
                  type="email"
                  :maxlength="254"
                  autocomplete="off"
                  class="w-full min-w-0 sm:flex-1"
                />
                <UButton
                  type="submit"
                  color="neutral"
                  variant="outline"
                  :loading="lookup.busy.value"
                  class="shrink-0"
                  >{{ tx("Cerca persona") }}</UButton
                >
              </div>
            </UFormField>
          </UForm>
          <AppNotice
            color="error"
            class="ds-mt-field"
            :description="lookup.error.value"
          />
          <div
            v-if="searched"
            class="ds-mt-field ds-radius-container ds-outline ds-border ds-p-field"
          >
            <template v-if="found"
              ><p class="ds-type-body break-words">
                {{ found.name }} · {{ found.email }}
              </p>
              <UButton
                class="ds-mt-compact"
                :loading="command.isPending.value"
                @click="add"
                >{{
                  found.excluded
                    ? tx("Riammetti come Partecipante")
                    : tx("Aggiungi al progetto")
                }}</UButton
              ></template
            >
            <p v-else class="ds-type-body ds-text-muted">
              {{ tx("Nessun account con questa email.") }}
            </p>
          </div>
        </template>
      </template></AppModal
    >
    <AppModal
      :open="!!action"
      :title="title"
      :busy="command.isPending.value"
      @update:open="
        (value) => {
          if (!value) action = null;
        }
      "
      ><template #body>
        <p class="ds-type-body break-words">{{ action?.person.name }}</p>
        <p class="ds-mt-compact ds-type-body ds-text-muted">
          {{
            action?.kind === "exclude"
              ? tx(
                  "La partecipazione diretta e il ruolo sul progetto saranno rimossi. Gli accessi amministrativi ereditati resteranno attivi.",
                )
              : action?.kind === "readmit"
                ? tx("La persona tornerà come partecipante in sola lettura.")
                : tx(
                    "L’amministratore gestisce questo progetto. La revoca conserva la partecipazione in sola lettura.",
                  )
          }}
        </p>
        <AppNotice
          color="error"
          class="ds-mt-field"
          :description="
            command.error.value ? formatActionError(command.error.value) : ''
          "
        />
        <div class="ds-mt-field flex flex-wrap ds-gap-compact">
          <UButton :loading="command.isPending.value" @click="runAction">{{
            title
          }}</UButton><UButton
            color="neutral"
            variant="outline"
            :disabled="command.isPending.value"
            @click="action = null"
          >
            {{ tx("Annulla") }}
          </UButton>
        </div>
      </template></AppModal
    >
  </div>
</template>
