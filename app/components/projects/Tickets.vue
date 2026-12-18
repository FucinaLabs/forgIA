<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import type { ProjectRecord } from "#shared/types/projects";
import {
  ticketingConnectionSchema,
  type TicketingConnection,
} from "#shared/schemas/ticketing";
import { formatActionError } from "~/utils/errors";
import {
  ticketingLabels,
  type TicketingProviderId,
} from "#shared/ticketing/providers";
const props = defineProps<{ project: ProjectRecord; active: boolean }>();

const { tx, localizedSchema } = useAppLocale();
const { identity } = useIdentity();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const { $queryClient } = useNuxtApp();
const actionState = useAction();
const busy = actionState.busy;
const base = computed(() => `/api/projects/${props.project.id}/ticketing`);
const query = useQuery(
  computed(() => {
    const projectId = props.project.id;
    return {
      queryKey: ["ticketing", scope, projectId, "connections"],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<{ items: TicketingConnection[] }>(
          `/api/projects/${projectId}/ticketing`,
          { retry: 0, signal },
        ),
      enabled: props.active,
    };
  }),
);
const route = useRoute();
const selectedConnection = ref("");
const summaries = ref<
  Record<
    string,
    {
      name: string | null;
      loading: boolean;
      tickets: number | null;
      interviews: number | null;
    }
  >
>({});
const connections = computed(() =>
  query.error.value ? [] : (query.data.value?.items ?? []),
);
const connectionTabs = computed(() =>
  connections.value.map((item) => {
    const sameSystem = connections.value.filter(
      (other) => other.systemId === item.systemId,
    );
    const fullProjectName = summaries.value[item.id]?.name;
    const projectName =
      item.provider === "github" && fullProjectName?.includes("/")
        ? fullProjectName.split("/").at(-1)
        : fullProjectName;
    const suffix =
      projectName ||
      (sameSystem.length > 1
        ? `${tx("Progetto esterno")} ${sameSystem.findIndex((other) => other.id === item.id) + 1}`
        : "");
    return {
      label: suffix ? `${item.name} · ${suffix}` : item.name,
      value: item.id,
      provider: item.provider,
      summary: summaries.value[item.id],
    };
  }),
);
watch(
  [connections, () => route.query.ticketing],
  ([items, requested]) => {
    if (
      typeof requested === "string" &&
      items.some((item) => item.id === requested)
    ) {
      selectedConnection.value = requested;
    } else if (!items.some((item) => item.id === selectedConnection.value)) {
      selectedConnection.value = items[0]?.id ?? "";
    }
  },
  { immediate: true },
);
const { syncToUrl } = useUrlQuerySync(
  () => ({
    ticketing:
      selectedConnection.value &&
      selectedConnection.value !== connections.value[0]?.id
        ? selectedConnection.value
        : undefined,
  }),
  { enabled: () => props.active && connections.value.length > 0 },
);
watch(selectedConnection, () => {
  syncToUrl();
});
const manages = computed(
  () =>
    props.project.state === "active" &&
    !!identity.value?.capabilities.includes("integrations.view") &&
    props.project.capabilities.includes("project.ticketing.manage"),
);
const connectionOpen = ref(false);
const chosenProvider = ref<TicketingProviderId>("redmine");
const disconnecting = ref<TicketingConnection | null>(null);
const connection = reactive({
  systemId: "",
  externalProject: "",
  issueTypeId: "",
});
const systems = useTicketingSystems(
  computed(() => manages.value && props.active),
);
const chosenSystem = computed(() =>
  systems.data.value?.items.find((system) => system.id === connection.systemId),
);
const message = ref("");
function openAssociation(provider: TicketingProviderId) {
  chosenProvider.value = provider;
  connection.systemId = "";
  connection.externalProject = "";
  connection.issueTypeId = "";
  connectionOpen.value = true;
}
defineExpose({ openAssociation });
async function invalidate() {
  await $queryClient.invalidateQueries({ queryKey: ["ticketing", scope] });
}
async function add() {
  message.value = "";
  await actionState.run(async () => {
    const result = await request<{ id: string }>(base.value, {
      method: "POST",
      body: {
        systemId: connection.systemId,
        externalProject: connection.externalProject,
        ...(chosenProvider.value === "jira"
          ? { issueTypeId: connection.issueTypeId }
          : {}),
      },
      retry: 0,
    });
    connectionOpen.value = false;
    Object.assign(connection, {
      systemId: "",
      externalProject: "",
      issueTypeId: "",
    });
    message.value = tx("Collegamento ticketing aggiunto.");
    await invalidate();
    selectedConnection.value = result.id;
  });
}
async function remove() {
  const target = disconnecting.value;
  if (!target) return;
  message.value = "";
  await actionState.run(async () => {
    await request(`${base.value}/${target.id}`, {
      method: "POST",
      body: { action: "disconnect" },
      retry: 0,
    });
    disconnecting.value = null;
    message.value = tx("Collegamento rimosso.");
    $queryClient.removeQueries({
      predicate: (item) =>
        item.queryKey[0] === "ticketing" &&
        item.queryKey[1] === scope &&
        item.queryKey[2] === props.project.id &&
        item.queryKey[4] === target.id,
    });
    await invalidate();
  });
}
</script>
<template>
  <div class="min-w-0 ds-stack-section">
    <AppNotice
      v-if="query.error.value"
      :trigger="query.error.value"
      color="error"
      :title="formatActionError(query.error.value)"
      :actions="[
        { label: tx('Riprova caricamento'), onClick: () => query.refetch() },
      ]"
    />
    <AppNotice color="error" :description="actionState.error.value" />
    <AppNotice v-if="message" :title="message" color="success" />
    <p
      v-if="query.isPending.value"
      role="status"
      class="ds-type-body ds-text-muted"
    >
      {{ tx("Caricamento…") }}
    </p>
    <p
      v-else-if="!query.error.value && !connections.length"
      class="ds-type-body ds-text-muted"
    >
      {{ tx("Nessun collegamento al ticketing.") }}
    </p>
    <div
      v-if="connections.length > 1"
      class="flex min-w-0 max-w-full overflow-x-auto ds-pb-section"
    >
      <UTabs
        v-model="selectedConnection"
        :items="connectionTabs"
        :content="false"
        :aria-label="tx('Sistemi di ticketing')"
      >
        <template #leading="{ item }"
          ><TicketingProviderLogo :provider="item.provider"
        /></template>
        <template #trailing="{ item }">
          <UIcon
            v-if="!item.summary || item.summary.loading"
            name="i-lucide-loader-circle"
            class="ds-size-icon motion-safe:animate-spin"
            :aria-label="tx('Caricamento…')"
          />
          <UBadge
            v-if="item.summary?.interviews != null"
            color="neutral"
            variant="subtle"
            icon="i-lucide-messages-square"
            :aria-label="`${tx('Le mie interviste')}: ${item.summary.interviews}`"
            >{{ item.summary.interviews }}</UBadge
          >
          <UBadge
            v-if="item.summary?.tickets != null"
            color="neutral"
            variant="subtle"
            icon="i-lucide-ticket"
            :aria-label="`${tx('Ticket assegnati a me')}: ${item.summary.tickets}`"
            >{{ item.summary.tickets }}</UBadge
          >
        </template>
      </UTabs>
    </div>
    <AppSection
      variant="framed"
      v-for="item in connections"
      v-show="selectedConnection === item.id"
      :key="`${scope}:${project.id}:${item.id}`"
      :aria-label="tx('Ticket di {value0}', { value0: item.name })"
      class="min-w-0 ds-stack-section"
    >
      <ProjectsTicketConnection
        :project-id="project.id"
        :connection="item"
        :selected="selectedConnection === item.id"
        :active="active"
        :manages="manages"
        :busy="busy"
        :can-interview="
          project.state === 'active' &&
          project.capabilities.includes('project.update')
        "
        @summary="summaries = { ...summaries, [item.id]: $event }"
        @disconnect="disconnecting = item"
      >
        <template v-if="connections.length === 1" #context>
          <TicketingProviderLogo :provider="item.provider" />
          <span class="min-w-0 ds-type-component ds-font-semibold break-words">
            {{ connectionTabs.find((tab) => tab.value === item.id)?.label }}
          </span>
        </template>
      </ProjectsTicketConnection>
    </AppSection>
    <AppModal
      v-model:open="connectionOpen"
      :title="tx('Associa progetto esterno')"
      :busy="busy"
    >
      <template #body>
        <UForm
          :state="connection"
          :schema="
            localizedSchema(
              chosenProvider === 'jira'
                ? ticketingConnectionSchema
                : ticketingConnectionSchema.omit({ issueTypeId: true }),
            )
          "
          class="ds-stack-field"
          @submit="add"
        >
          <UFormField
            name="systemId"
            :label="tx('Sistema di ticketing')"
            required
          >
            <AppSelectMenu
              v-model="connection.systemId"
              :items="
                (systems.data.value?.items || []).filter(
                  (system) => system.provider === chosenProvider,
                )
              "
              value-key="id"
              label-key="name"
              :aria-label="tx('Sistema di ticketing')"
              class="w-full"
            />
          </UFormField>
          <p
            v-if="chosenSystem && !chosenSystem.hasCredential"
            class="ds-type-body ds-text-muted"
          >
            {{
              tx(
                chosenProvider === "jira"
                  ? "Collega il tuo account Jira in Integrazioni dell’organizzazione per cercare i progetti esterni."
                  : "Collega la tua chiave personale in Integrazioni dell’organizzazione per cercare i progetti esterni.",
              )
            }}
          </p>
          <UFormField
            name="externalProject"
            :label="tx(ticketingLabels[chosenProvider].project)"
            required
          >
            <TicketingProjectPicker
              v-model="connection.externalProject"
              :system-id="connection.systemId"
              :provider="chosenProvider"
              :enabled="!!chosenSystem?.hasCredential"
            />
          </UFormField>
          <UFormField
            v-if="chosenProvider === 'jira'"
            name="issueTypeId"
            :label="tx('Tipo di issue Jira')"
            required
          >
            <TicketingIssueTypePicker
              v-model="connection.issueTypeId"
              :system-id="connection.systemId"
              :external-project="connection.externalProject"
              :enabled="!!chosenSystem?.hasCredential"
            />
            <p class="ds-type-metadata ds-text-muted">
              {{
                tx(
                  "Il tipo selezionato sarà usato per i nuovi ticket creati dall’intervista.",
                )
              }}
            </p>
          </UFormField>
          <AppFormActions
            ><UButton type="submit" :loading="busy">{{
              tx("Collega")
            }}</UButton></AppFormActions
          >
        </UForm>
      </template>
    </AppModal>
    <AppConfirmModal
      :open="!!disconnecting"
      :title="tx('Scollega associazione')"
      :body="
        tx(
          'Sarà rimossa solo l’associazione a questo progetto. Il sistema dell’organizzazione, le chiavi personali e i ticket esterni resteranno invariati.',
        )
      "
      :confirmation-text="tx('SCOLLEGA')"
      :confirm-label="tx('Scollega')"
      :cancel-label="tx('Annulla')"
      :busy="busy"
      :error="actionState.error.value"
      @update:open="
        !$event && ((disconnecting = null), (actionState.error.value = ''))
      "
      @confirm="remove"
    />
  </div>
</template>
