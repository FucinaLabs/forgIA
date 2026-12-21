<script setup lang="ts">
const { tx } = useAppLocale();
const { identity } = useIdentity();
import type { ProjectFields } from "#shared/types/projects";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{ id: string }>();
const router = useRouter();
const hash = useHydratedHash();
const section = computed(() => {
  if (hash.value === "#ticket") return "tickets";
  if (hash.value === "#implementations") return "implementations";
  if (hash.value === "#repository") return "repositories";
  if (hash.value === "#knowledge") return "knowledge";
  if (hash.value === "#participants") return "participants";
  return "overview";
});
const repositoryList = ref<{ openCreate: () => void } | null>(null);
const knowledgeList = ref<{ openCreate: () => void } | null>(null);
const title = computed(() => {
  if (section.value === "repositories") return tx("Repository");
  if (section.value === "knowledge") return tx("Knowledge");
  if (section.value === "tickets") return tx("Ticket");
  if (section.value === "implementations") return tx("Implementazioni");
  if (section.value === "participants") return tx("Partecipanti");
  return tx("Panoramica");
});
const participantList = ref<{ openAdd: () => void } | null>(null);
const ticketList = ref<{
  openAssociation: (
    provider: import("#shared/ticketing/providers").TicketingProviderId,
  ) => void;
} | null>(null);
const quickAction = computed(() => {
  if (
    data.value?.state === "active" &&
    section.value === "repositories" &&
    data.value.capabilities.includes("project.repositories.manage")
  )
    return {
      label: tx("Collega repository"),
      icon: "i-lucide-plus",
      onSelect: () => repositoryList.value?.openCreate(),
    };
  if (
    data.value?.state === "active" &&
    section.value === "knowledge" &&
    data.value.capabilities.includes("project.update")
  )
    return {
      label: tx("Aggiungi documento"),
      icon: "i-lucide-plus",
      onSelect: () => knowledgeList.value?.openCreate(),
    };
  if (
    data.value?.state === "active" &&
    section.value === "participants" &&
    data.value.capabilities.includes("project.participants.manage")
  )
    return {
      label: tx("Aggiungi partecipante"),
      icon: "i-lucide-user-plus",
      onSelect: () => participantList.value?.openAdd(),
    };
  return actions.value[0];
});
const actionButton = ref<{ focus: () => void } | null>(null);
function restoreActionFocus(event: Event) {
  event.preventDefault();
  actionButton.value?.focus();
}
const { data, error, isPending, isFetching, refetch } = useProjectResource(
  toRef(props, "id"),
  "detail",
);
const command = useProjectCommand(toRef(props, "id"));
const editing = ref(false);
const logoBusy = ref(false);
const logoError = ref("");
const resources = useResourceContext();
const editRevision = ref(0);
const transferring = ref(false);
const destination = ref("");
type StateAction = "archive" | "reactivate" | "delete" | "restore" | "purge";
const action = ref<StateAction | null>(null);
const actionRevision = ref(0);
const labels = {
  get archive() {
    return tx("Archivia progetto");
  },
  get reactivate() {
    return tx("Riattiva progetto");
  },
  get delete() {
    return tx("Sposta nel cestino");
  },
  get restore() {
    return tx("Ripristina progetto");
  },
  get purge() {
    return tx("Elimina definitivamente");
  },
};
const descriptions = {
  get archive() {
    return tx(
      "Il progetto diventerà di sola lettura. Dati, partecipanti e permessi saranno conservati.",
    );
  },
  get reactivate() {
    return tx(
      "Il progetto tornerà modificabile dalle persone che lo gestiscono.",
    );
  },
  get delete() {
    return tx(
      "Il progetto sarà spostato nel cestino conservando dati, partecipanti e ruoli.",
    );
  },
  get restore() {
    return tx(
      "Il progetto sarà ripristinato nello stato precedente: attivo oppure archiviato.",
    );
  },
  get purge() {
    return tx(
      "Il progetto e i suoi collegamenti saranno eliminati definitivamente da ForgIA. Le risorse esterne resteranno intatte. L’operazione non è reversibile.",
    );
  },
};
function edit() {
  if (!data.value) return;
  editRevision.value = data.value.revision;
  command.reset();
  logoError.value = "";
  editing.value = true;
}
function transfer() {
  if (!data.value) return;
  editRevision.value = data.value.revision;
  destination.value = "";
  command.reset();
  transferring.value = true;
}
function confirm(value: StateAction) {
  if (!data.value) return;
  actionRevision.value = data.value.revision;
  command.reset();
  action.value = value;
}
async function save(input: ProjectFields, logo?: File | null) {
  if (logoBusy.value) return;
  logoBusy.value = true;
  logoError.value = "";
  const revision = editRevision.value;
  try {
    if (logo === undefined) {
      await command.mutateAsync({
        kind: "update",
        input: { ...input, revision },
      });
    } else {
      const url = `/api/projects/${props.id}/photo`;
      if (logo === null) {
        await resources.request(url, {
          method: "DELETE",
          body: { revision, fields: input },
          retry: 0,
        });
      } else {
        const body = new FormData();
        body.set("name", input.name);
        body.set("description", input.description);
        body.set("logo", logo);
        await resources.request(url, {
          method: "PUT",
          query: { revision },
          body,
          retry: 0,
        });
      }
      await resources.invalidate();
    }
    editing.value = false;
  } catch (cause) {
    logoError.value = formatActionError(cause);
    if (logo !== undefined) await resources.failed(cause);
  } finally {
    logoBusy.value = false;
  }
}
async function move() {
  try {
    await command.mutateAsync({
      kind: "transfer",
      input: { revision: editRevision.value, clientId: destination.value },
    });
    transferring.value = false;
  } catch {
    /* Display the error in the dialog. */
  }
}
async function runAction() {
  if (!action.value) return;
  const value = action.value;
  try {
    await command.mutateAsync({
      kind: "state",
      action: value,
      revision: actionRevision.value,
    });
    action.value = null;
    if (value === "purge" || value === "delete") await router.push("/projects");
  } catch {
    /* Display the error in the dialog. */
  }
}
const actions = computed(() => {
  const project = data.value;
  if (!project) return [];
  const can = (cap: string) =>
    project.capabilities.includes(cap as (typeof project.capabilities)[number]);
  const items = [];
  if (project.state === "active" && can("project.update"))
    items.push({
      label: tx("Modifica dati"),
      icon: "i-lucide-pencil",
      onSelect: edit,
    });
  if (project.state === "active" && can("project.transfer"))
    items.push({
      label: tx("Trasferisci progetto"),
      icon: "i-lucide-arrow-right-left",
      onSelect: transfer,
    });
  const states = [
    [
      "archive",
      project.state === "active",
      "project.archive",
      "i-lucide-archive",
    ],
    [
      "reactivate",
      project.state === "archived",
      "project.reactivate",
      "i-lucide-archive-restore",
    ],
    ["delete", project.state !== "trash", "project.delete", "i-lucide-trash-2"],
    [
      "restore",
      project.state === "trash",
      "project.restore",
      "i-lucide-undo-2",
    ],
    ["purge", project.state === "trash", "project.purge", "i-lucide-trash-2"],
  ] as const;
  for (const [value, applicable, capability, icon] of states)
    if (applicable && can(capability))
      items.push({
        label: labels[value],
        icon,
        onSelect: () => confirm(value),
      });
  return items;
});
useHead({
  title: computed(() => tx("{value0} · ForgIA", { value0: title.value })),
});
</script>
<template>
  <div class="min-w-0" :aria-busy="isFetching">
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
      {{ tx("Caricamento del progetto…") }}
    </p>
    <template v-if="data">
      <AppPageHeading :title="title" />
      <ClientOnly
        ><Teleport to="#section-actions"
          ><AppFormActions>
            <IntegrationsServiceMenu
              v-if="
                section === 'tickets' &&
                data.state === 'active' &&
                identity?.capabilities.includes('integrations.view') &&
                data.capabilities.includes('project.ticketing.manage')
              "
              label="Associa progetto al ticketing"
              secondary
              @select="(provider) => ticketList?.openAssociation(provider)"
            />
            <AppSplitButton
              v-else-if="quickAction && section !== 'tickets'"
              ref="actionButton"
              :label="quickAction.label"
              :icon="quickAction.icon"
              :items="quickAction === actions[0] ? actions.slice(1) : actions"
              :menu-label="tx('Azioni del progetto')"
              @click="quickAction.onSelect()"
            /> </AppFormActions></Teleport
      ></ClientOnly>
      <div class="flex min-w-0 flex-col ds-gap-section">
        <AppSection
          v-if="section === 'overview'"
          variant="framed"
          class="min-w-0"
        >
          <AppStatusBadge
            v-if="data.state !== 'active'"
            status="neutral"
            :icon="
              data.state === 'trash' ? 'i-lucide-trash-2' : 'i-lucide-archive'
            "
            class="ds-mb-field"
            >{{
              data.state === "trash" ? tx("Nel cestino") : tx("Archiviato")
            }}</AppStatusBadge
          >
          <div class="flex items-center ds-gap-compact ds-mb-field min-w-0">
            <AppResourceLogo
              kind="projects"
              :id="data.id"
              :name="data.name"
              :has-photo="!!data.hasPhoto"
              :revision="data.revision"
              size="xl"
            />
            <div class="flex items-center ds-gap-micro min-w-0">
              <h2 class="ds-type-section ds-font-semibold break-words min-w-0">
                {{ data.name }}
              </h2>
              <AppFavoriteButton
                v-if="data.state !== 'trash'"
                type="project"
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
        <ProjectsTickets
          v-if="section === 'tickets'"
          ref="ticketList"
          :project="data"
          :active="section === 'tickets'"
        />
        <ImplementationsList
          v-if="section === 'implementations'"
          :project="data"
        />
        <ProjectsRepositories
          v-if="section === 'repositories'"
          ref="repositoryList"
          :project="data"
        />
        <ProjectsKnowledge
          v-if="section === 'knowledge'"
          ref="knowledgeList"
          :project="data"
        />
        <ProjectsParticipants
          v-if="section === 'participants'"
          ref="participantList"
          :project="data"
        />
      </div>
      <AppModal
        v-model:open="editing"
        :content="{ onCloseAutoFocus: restoreActionFocus }"
        :title="tx('Modifica progetto')"
        :busy="command.isPending.value || logoBusy"
        ><template #body
          ><ProjectsForm
            :initial="data"
            :logo-url="
              data.hasPhoto ? `/api/projects/${data.id}/photo` : undefined
            "
            :busy="command.isPending.value || logoBusy"
            :error="
              logoError ||
              (command.error.value
                ? formatActionError(command.error.value)
                : '')
            "
            @save="save"
            @cancel="editing = false" /></template
      ></AppModal>
      <AppModal
        v-model:open="transferring"
        size="sm"
        :content="{ onCloseAutoFocus: restoreActionFocus }"
        :title="tx('Trasferisci progetto')"
        :busy="command.isPending.value"
        ><template #body
          ><form class="ds-stack-group" @submit.prevent="move">
            <p class="ds-type-body ds-text-muted">
              {{
                tx(
                  "Scegli un cliente su cui puoi creare progetti. Identità del progetto, partecipanti e permessi saranno conservati.",
                )
              }}
            </p>
            <UFormField :label="tx('Cliente di destinazione')" required
              ><ProjectsClientPicker v-model="destination" /></UFormField
            ><AppNotice
              color="error"
              :description="
                command.error.value
                  ? formatActionError(command.error.value)
                  : ''
              "
            />
            <AppFormActions>
              <UButton
                type="submit"
                :disabled="!destination"
                :loading="command.isPending.value"
              >
                {{ tx("Trasferisci progetto") }} </UButton><UButton
                color="neutral"
                variant="outline"
                :disabled="command.isPending.value"
                @click="transferring = false"
              >
                {{ tx("Annulla") }}
              </UButton>
            </AppFormActions>
          </form></template
        ></AppModal
      >
    </template>
    <AppConfirmModal
      :open="!!action"
      :content="{ onCloseAutoFocus: restoreActionFocus }"
      :title="action ? labels[action] : ''"
      :description="action ? descriptions[action] : ''"
      :confirmation-text="
        action === 'restore'
          ? tx('RIPRISTINA')
          : action === 'reactivate'
            ? undefined
            : action === 'archive'
              ? tx('ARCHIVIA')
              : tx('ELIMINA')
      "
      :confirm-label="action ? labels[action] : ''"
      :confirm-color="action === 'purge' ? 'error' : 'primary'"
      :cancel-label="tx('Annulla')"
      :busy="command.isPending.value"
      :error="command.error.value ? formatActionError(command.error.value) : ''"
      @update:open="!$event && (action = null)"
      @confirm="runAction"
    />
  </div>
</template>
