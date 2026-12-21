<script setup lang="ts">
const { tx } = useAppLocale();
const { identity } = useIdentity();
import type { ClientFields } from "#shared/types/clients";
import { formatActionError } from "~/utils/errors";

const props = defineProps<{ id: string }>();
const router = useRouter();
const hydrationReady = useHydrationReady();
const hash = useHydratedHash();
const section = computed(() =>
  hash.value === "#projects" &&
  identity.value?.capabilities.includes("projects.view")
    ? "projects"
    : "info",
);
const { data, error, isPending, isFetching, refetch, update, changeState } =
  useClient(toRef(props, "id"));
const editing = ref(false);
const logoBusy = ref(false);
const logoError = ref("");
const request = useOrganizationFetch();
const { $queryClient } = useNuxtApp();
const scope = useOrganizationScope();
const actionButton = useTemplateRef<{
  focus?: () => void;
  focusMenu?: () => void;
  $el?: HTMLButtonElement;
}>("actionButton");
const returnToPrimary = ref(false);
function restoreActionFocus(event: Event) {
  event.preventDefault();
  if (returnToPrimary.value && actionButton.value?.focus)
    actionButton.value.focus();
  else if (actionButton.value?.focusMenu) actionButton.value.focusMenu();
  else actionButton.value?.$el?.focus();
}
const projectList = ref<{ openCreate: () => void } | null>(null);
const canCreateProject = computed(
  () =>
    !data.value?.deletedAt &&
    identity.value?.capabilities.includes("projects.view") &&
    data.value?.capabilities.includes("client.projects.create"),
);
const primaryAction = computed(() => {
  if (
    data.value?.deletedAt &&
    data.value.capabilities.includes("client.restore")
  )
    return "restore";
  if (
    section.value === "info" &&
    !data.value?.deletedAt &&
    data.value?.capabilities.includes("client.update")
  )
    return "edit";
  return canCreateProject.value ? "create" : null;
});
const title = computed(() =>
  section.value === "projects" ? tx("Progetti") : tx("Panoramica"),
);
async function createProject() {
  if (section.value !== "projects") {
    await router.push({ hash: "#projects" });
    await nextTick();
  }
  projectList.value?.openCreate();
}
function runPrimaryAction() {
  if (primaryAction.value === "edit") edit(true);
  else if (primaryAction.value === "create") void createProject();
  else if (primaryAction.value === "restore") confirm("restore");
}
const actions = computed(() => {
  const client = data.value;
  if (!client) return [];
  return [
    ...(section.value === "info" &&
    canCreateProject.value &&
    primaryAction.value !== "create"
      ? [
          {
            label: tx("Nuovo progetto"),
            icon: "i-lucide-plus",
            onSelect: () => void createProject(),
          },
        ]
      : []),
    ...(!client.deletedAt &&
    client.capabilities.includes("client.update") &&
    primaryAction.value !== "edit"
      ? [
          {
            label: tx("Modifica dati"),
            icon: "i-lucide-pencil",
            onSelect: () => edit(),
          },
        ]
      : []),
    ...(!client.deletedAt && client.capabilities.includes("client.delete")
      ? [
          {
            label: tx("Sposta nel cestino"),
            icon: "i-lucide-trash-2",
            color: "error" as const,
            onSelect: () => confirm("delete"),
          },
        ]
      : []),
    ...(client.deletedAt &&
    primaryAction.value !== "restore" &&
    client.capabilities.includes("client.restore")
      ? [
          {
            label: tx("Ripristina cliente"),
            icon: "i-lucide-undo-2",
            onSelect: () => confirm("restore"),
          },
        ]
      : []),
    ...(client.deletedAt && client.capabilities.includes("client.purge")
      ? [
          {
            label: tx("Elimina definitivamente"),
            color: "error" as const,
            onSelect: () => confirm("purge"),
          },
        ]
      : []),
  ];
});
const editRevision = ref(0);
const action = ref<"delete" | "restore" | "purge" | null>(null);
const actionRevision = ref(0);
const labels = {
  get delete() {
    return tx("Sposta nel cestino");
  },
  get restore() {
    return tx("Ripristina cliente");
  },
  get purge() {
    return tx("Elimina definitivamente");
  },
};
const descriptions = {
  get delete() {
    return tx(
      "Il cliente verrà spostato nel cestino. I suoi dati e i permessi saranno conservati.",
    );
  },
  get restore() {
    return tx(
      "Il cliente tornerà nell’elenco ordinario con i permessi ancora assegnati.",
    );
  },
  get purge() {
    return tx(
      "Il cliente e le assegnazioni dei suoi permessi saranno rimossi definitivamente da ForgIA. L’operazione non è reversibile.",
    );
  },
};
function edit(fromPrimary = false) {
  if (!data.value) return;
  returnToPrimary.value = fromPrimary;
  editRevision.value = data.value.revision;
  update.reset();
  logoError.value = "";
  editing.value = true;
}
function confirm(value: "delete" | "restore" | "purge") {
  if (!data.value) return;
  actionRevision.value = data.value.revision;
  changeState.reset();
  action.value = value;
}
async function save(input: ClientFields, logo?: File | null) {
  if (logoBusy.value) return;
  logoBusy.value = true;
  logoError.value = "";
  try {
    await update.mutateAsync({ ...input, revision: editRevision.value });
    editRevision.value += 1;
    if (logo !== undefined) {
      await request(
        `/api/clients/${props.id}/photo`,
        logo === null
          ? {
              method: "DELETE",
              body: { revision: editRevision.value },
              retry: 0,
            }
          : {
              method: "PUT",
              query: { revision: editRevision.value },
              body: logo,
              headers: { "content-type": logo.type },
              retry: 0,
            },
      );
      editRevision.value += 1;
      await $queryClient.invalidateQueries({ queryKey: ["clients", scope] });
      await $queryClient.invalidateQueries({ queryKey: ["projects", scope] });
      await refetch();
    }
    editing.value = false;
  } catch (error) {
    logoError.value = formatActionError(error);
  } finally {
    logoBusy.value = false;
  }
}
async function runAction() {
  if (!action.value) return;
  const value = action.value;
  try {
    await changeState.mutateAsync({
      action: value,
      revision: actionRevision.value,
    });
    action.value = null;
    // A trashed client can become invisible to its former editor.
    await router.push("/clients");
  } catch {
    /* The confirmation dialog displays the error. */
  }
}
useHead({
  title: computed(() =>
    tx("{value0} · ForgIA", { value0: data.value?.name || tx("Cliente") }),
  ),
});
</script>

<template>
  <div :aria-busy="hydrationReady && isFetching" class="min-w-0">
    <AppNotice
      v-if="error"
      :trigger="error"
      :title="formatActionError(error)"
      color="error"
      :actions="[
        { label: tx('Riprova caricamento'), onClick: () => refetch() },
      ]"
    />
    <p
      v-if="isPending && !data"
      role="status"
      class="ds-type-body ds-text-muted"
    >
      {{ tx("Caricamento del cliente…") }}
    </p>
    <template v-if="data">
      <AppPageHeading :title="title" />
      <ClientOnly
        ><Teleport to="#section-actions"
          ><AppFormActions>
            <AppSplitButton
              v-if="primaryAction"
              ref="actionButton"
              :label="
                primaryAction === 'edit'
                  ? tx('Modifica dati')
                  : primaryAction === 'restore'
                    ? tx('Ripristina cliente')
                    : tx('Nuovo progetto')
              "
              :icon="
                primaryAction === 'edit'
                  ? 'i-lucide-pencil'
                  : primaryAction === 'restore'
                    ? 'i-lucide-undo-2'
                    : 'i-lucide-plus'
              "
              :items="actions"
              :menu-label="tx('Azioni del cliente')"
              @click="runPrimaryAction"
            />
            <UDropdownMenu
              v-else-if="actions.length"
              :items="actions"
              :content="{ align: 'end' }"
              ><UButton
                ref="actionButton"
                icon="i-lucide-chevron-down"
                :aria-label="tx('Azioni del cliente')"
            /></UDropdownMenu> </AppFormActions></Teleport
      ></ClientOnly>
      <div class="flex min-w-0 flex-col ds-gap-section">
        <AppSection
          v-if="section === 'info'"
          variant="framed"
          id="descrizione"
          class="min-w-0"
        >
          <AppStatusBadge
            v-if="data.deletedAt"
            status="neutral"
            icon="i-lucide-trash-2"
            class="ds-mb-field"
          >
            {{ tx("Nel cestino") }}
          </AppStatusBadge>
          <div class="flex items-center ds-gap-compact ds-mb-field min-w-0">
            <ClientsPhoto
              :id="id"
              :name="data.name"
              :has-photo="data.hasPhoto"
              :revision="data.revision"
              size="xl"
            />
            <div class="flex items-center ds-gap-micro min-w-0">
              <h2 class="ds-type-section ds-font-semibold break-words min-w-0">
                {{ data.name }}
              </h2>
              <AppFavoriteButton
                v-if="!data.deletedAt"
                type="client"
                :id="data.id"
                :name="data.name"
                size="xs"
                class="shrink-0"
              />
            </div>
          </div>
          <h2 class="ds-font-semibold">{{ tx("Descrizione") }}</h2>
          <p
            class="ds-mt-compact ds-type-body break-words whitespace-pre-wrap ds-text-muted"
          >
            {{ data.description || tx("Nessuna descrizione.") }}
          </p>
        </AppSection>
        <section
          v-if="
            section === 'projects' &&
            !data.deletedAt &&
            identity?.capabilities.includes('projects.view')
          "
          class="min-w-0 ds-stack-section"
          :aria-label="tx('Progetti del cliente')"
        >
          <ProjectsList
            ref="projectList"
            :client-id="id"
            :client-name="data.name"
            :show-create="false"
          />
        </section>
      </div>
      <AppModal
        :content="{ onCloseAutoFocus: restoreActionFocus }"
        v-model:open="editing"
        :title="tx('Modifica cliente')"
        :busy="update.isPending.value || logoBusy"
      >
        <template #body
          ><ClientsForm
            :initial="data"
            :logo-url="
              data.hasPhoto ? `/api/clients/${data.id}/photo` : undefined
            "
            :busy="update.isPending.value || logoBusy"
            :error="
              logoError ||
              (update.error.value ? formatActionError(update.error.value) : '')
            "
            :submit-label="tx('Salva modifiche')"
            @save="save"
            @cancel="editing = false"
        /></template>
      </AppModal>
    </template>
    <AppConfirmModal
      :open="!!action"
      :title="action ? labels[action] : ''"
      :description="action ? descriptions[action] : ''"
      :confirmation-text="action === 'restore' ? undefined : tx('ELIMINA')"
      :confirm-label="action ? labels[action] : ''"
      :confirm-color="action === 'purge' ? 'error' : 'primary'"
      :cancel-label="tx('Annulla')"
      :busy="changeState.isPending.value"
      :error="
        changeState.error.value
          ? formatActionError(changeState.error.value)
          : ''
      "
      @update:open="!$event && (action = null)"
      @confirm="runAction"
    />
  </div>
</template>
