<script setup lang="ts">
import {
  INTERVIEW_ATTACHMENT_LIMITS,
  detectImageMime,
  validateAttachmentSelection,
} from "#shared/interviews/attachments";
import { aiOptions } from "~/queries/ai";
import { subscriptionLabels } from "#shared/schemas/ai";
import { useQuery } from "@tanstack/vue-query";
import { interviewListOptions, interviewKeys } from "~/queries/interviews";
import {
  interviewCreateSchema,
  interviewLinkAttachmentSchema,
  type InterviewAttachment,
  type SavedInterview,
  type InterviewSummary,
} from "#shared/schemas/saved-interviews";
import type { TicketingConnection, Ticket } from "#shared/schemas/ticketing";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{
  projectId: string;
  connection: TicketingConnection;
}>();
const { tx, localizedSchema, formatDate } = useAppLocale();
const { designUi } = useDesignSystem();
const request = useCompanyFetch(),
  scope = useCompanyScope(),
  route = useRoute(),
  router = useRouter();
const { $queryClient } = useNuxtApp();
const action = useAction();
const ai = useQuery(aiOptions(request, scope));
const selectedAi = computed(() =>
  ai.data.value?.items.find((item) => item.isDefault && item.model),
);
const list = useQuery(
  computed(() =>
    interviewListOptions(request, scope, props.projectId, props.connection.id),
  ),
);
const interviewStatusLabels = {
  ready: "Da avviare",
  running: "Analisi in corso",
  question: "In attesa di risposta",
  proposal: "Proposta da confermare",
  publishing: "Pubblicazione in corso",
  published: "Pubblicata",
  uncertain: "Esito da verificare",
} as const satisfies Record<SavedInterview["state"], string>;
const interviewStatusColors = {
  ready: "neutral",
  running: "info",
  question: "warning",
  proposal: "primary",
  publishing: "info",
  published: "success",
  uncertain: "error",
} as const satisfies Record<
  SavedInterview["state"],
  "neutral" | "info" | "warning" | "primary" | "success" | "error"
>;
const statusFilter = ref<SavedInterview["state"][]>([
  "ready",
  "running",
  "question",
  "proposal",
  "uncertain",
]);
const statusOptions = computed(() => [
  ...Object.entries(interviewStatusLabels).map(([value, label]) => ({
    value,
    label: tx(label),
  })),
]);
const emit = defineEmits<{ count: [count: number | null] }>();
watch(
  [list.data, list.error],
  ([data, error]) => emit("count", error ? null : (data?.items.length ?? null)),
  { immediate: true },
);
const selected = computed(() =>
  (route.query.ticketing === props.connection.id ||
    list.data.value?.items.some((item) => item.id === route.query.interview)) &&
  typeof route.query.interview === "string"
    ? route.query.interview
    : "",
);
const initialRequest = ref<string | null>(null);
const conversationSummary = ref<{ questions: number; answers: number } | null>(
  null,
);
const pendingStart = ref<SavedInterview | null>(null);
const precheckedStart = ref<{
  id: string;
  revision: number;
  acceptAvailableCopy: boolean;
} | null>(null);
watch(
  selected,
  (id) => {
    conversationSummary.value = null;
    initialRequest.value = null;
    if (!id || precheckedStart.value?.id !== id) precheckedStart.value = null;
  },
  { flush: "sync" },
);
const creating = ref(false),
  ticket = ref<Ticket | null>(null),
  startAfterCreate = ref(true),
  createdInterview = ref<{
    id: string;
    revision: number;
    mode: SavedInterview["mode"];
    title: string;
    updatedAt: string;
    attachments: InterviewAttachment[];
  } | null>(null),
  stagedFiles = ref<{ id: string; file: File; kind: "image" | "text" }[]>([]),
  stagedLinks = ref<{ id: string; url: string; name?: string }[]>([]),
  addingCreateLink = ref(false),
  createLinkUrl = ref(""),
  createLinkName = ref(""),
  createAttachmentError = ref("");
const createAttachmentPicker = useTemplateRef<HTMLInputElement>(
  "createAttachmentPicker",
);
function keepInterviewOpen(event: Event) {
  event.preventDefault();
}
const projectKnowledge = useProjectKnowledge(toRef(props, "projectId"));
const form = reactive({
  connectionId: "",
  topic: "",
  useProjectKnowledge: true,
});
function resetCreateDrafts() {
  startAfterCreate.value = true;
  createdInterview.value = null;
  stagedFiles.value = [];
  stagedLinks.value = [];
  addingCreateLink.value = false;
  createLinkUrl.value = "";
  createLinkName.value = "";
  createAttachmentError.value = "";
}
watch(creating, (isOpen) => {
  if (!isOpen) resetCreateDrafts();
});
function open(existing?: Ticket) {
  ticket.value = existing || null;
  form.connectionId = props.connection.id;
  form.topic = "";
  form.useProjectKnowledge = true;
  createModelChoice.value = defaultCreateModelChoice();
  action.error.value = "";
  resetCreateDrafts();
  creating.value = true;
}
defineExpose({ open });
async function select(id: string) {
  await router.replace({
    hash: route.hash,
    query: {
      ...route.query,
      ticketing: id ? props.connection.id : undefined,
      interview: id || undefined,
    },
  });
}
async function openInterview(row: InterviewSummary) {
  if (action.busy.value) return;
  if (row.state !== "ready") {
    await select(row.id);
    return;
  }
  await action.run(async () => {
    const detail = await request<SavedInterview>(
      `/api/projects/${props.projectId}/interviews/${row.id}`,
    );
    if (detail.state !== "ready") {
      $queryClient.setQueryData(
        interviewKeys.detail(scope, props.projectId, row.id),
        detail,
      );
      await select(row.id);
      return;
    }
    const checkedDetail = await request<SavedInterview>(
      `/api/projects/${props.projectId}/interviews/${row.id}`,
      {
        method: "POST",
        body: { action: "check", revision: detail.revision },
        retry: 0,
        timeout: 125000,
      },
    );
    $queryClient.setQueryData(
      interviewKeys.detail(scope, props.projectId, row.id),
      checkedDetail,
    );
    if (
      checkedDetail.sourceCheck?.some((item) => item.freshness !== "current")
    ) {
      pendingStart.value = checkedDetail;
      return;
    }
    precheckedStart.value = {
      id: checkedDetail.id,
      revision: checkedDetail.revision,
      acceptAvailableCopy: false,
    };
    await select(checkedDetail.id);
  });
}
async function confirmStart() {
  const item = pendingStart.value;
  if (!item) return;
  precheckedStart.value = {
    id: item.id,
    revision: item.revision,
    acceptAvailableCopy: true,
  };
  pendingStart.value = null;
  await select(item.id);
}
const editing = ref<SavedInterview | null>(null),
  deleting = ref<SavedInterview | null>(null),
  modelChoice = ref(""),
  createModelChoice = ref("");
const modelChoices = computed(() =>
  (ai.data.value?.items || []).flatMap((account) =>
    account.models.map((model) => ({
      label: `${subscriptionLabels[account.provider]} · ${model.name}`,
      value: JSON.stringify([account.provider, model.id]),
      supportsImages: model.supportsImages !== false,
      ai: {
        provider: account.provider,
        model: model.id,
        revision: account.revision,
      },
    })),
  ),
);
const chosenCreateAi = computed(
  () =>
    modelChoices.value.find((item) => item.value === createModelChoice.value)
      ?.ai,
);
const createModelSupportsImages = computed(
  () =>
    modelChoices.value.find((item) => item.value === createModelChoice.value)
      ?.supportsImages ?? true,
);
const createAttachmentAccept = computed(() =>
  createModelSupportsImages.value
    ? ".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp,.txt,.log,.md,.json,.csv,.xml,.yaml,.yml"
    : ".txt,.log,.md,.json,.csv,.xml,.yaml,.yml",
);
const stagedCount = computed(
  () =>
    stagedFiles.value.length +
    stagedLinks.value.length +
    (createdInterview.value?.attachments.length ?? 0),
);
const hasUnsupportedStagedImages = computed(
  () =>
    !createModelSupportsImages.value &&
    stagedFiles.value.some((item) => item.kind === "image"),
);
function formatCreateFileSize(sizeBytes: number) {
  if (!sizeBytes) return "";
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${Math.round(sizeBytes / 1024)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}
let disposed = false;
onBeforeUnmount(() => {
  disposed = true;
});
async function stageCreateFile(file: File) {
  await action.run(async () => {
    createAttachmentError.value = "";
    if (file.size > INTERVIEW_ATTACHMENT_LIMITS.maxImageBytes) {
      createAttachmentError.value = tx(
        "L’allegato supera il limite massimo consentito.",
      );
      return;
    }
    const data = new Uint8Array(await file.arrayBuffer());
    if (disposed) return;
    const existing = [
      ...(createdInterview.value?.attachments ?? []),
      ...stagedFiles.value.map((item) => ({
        kind: item.kind,
        sizeBytes: item.file.size,
      })),
      ...stagedLinks.value.map(() => ({ kind: "link", sizeBytes: 0 })),
    ];
    const error = validateAttachmentSelection(
      data,
      file.name,
      existing,
      createModelSupportsImages.value,
    );
    if (error) {
      createAttachmentError.value = tx(error);
      return;
    }
    stagedFiles.value.push({
      id: crypto.randomUUID(),
      file,
      kind: detectImageMime(data) ? "image" : "text",
    });
  });
}
function onCreateAttachmentSelected(event: Event) {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (input) input.value = "";
  if (file) {
    stageCreateFile(file).catch(() => {
      createAttachmentError.value = tx(
        "Impossibile leggere il file selezionato.",
      );
    });
  }
}
function onCreateTopicPaste(event: ClipboardEvent) {
  if (action.busy.value || stagedCount.value >= 10) return;
  const imageItem = [...(event.clipboardData?.items || [])].find((item) =>
    item.type.startsWith("image/"),
  );
  if (!imageItem) return;
  const file = imageItem.getAsFile();
  if (!file) return;
  event.preventDefault();
  stageCreateFile(file).catch(() => {
    createAttachmentError.value = tx(
      "Impossibile leggere il file selezionato.",
    );
  });
}
function addCreateLink() {
  createAttachmentError.value = "";
  if (stagedCount.value >= 10) return;
  const result = interviewLinkAttachmentSchema.safeParse({
    kind: "link",
    url: createLinkUrl.value,
    name: createLinkName.value.trim() || undefined,
  });
  if (!result.success) {
    createAttachmentError.value = tx(
      "Inserisci un URL http o https valido senza credenziali.",
    );
    return;
  }
  stagedLinks.value.push({
    id: crypto.randomUUID(),
    url: result.data.url,
    ...(result.data.name ? { name: result.data.name } : {}),
  });
  createLinkUrl.value = "";
  createLinkName.value = "";
  addingCreateLink.value = false;
}
function defaultCreateModelChoice() {
  if (selectedAi.value)
    return JSON.stringify([selectedAi.value.provider, selectedAi.value.model]);
  return modelChoices.value[0]?.value || "";
}
watch(
  [creating, selectedAi, modelChoices],
  ([isOpen]) => {
    if (
      isOpen &&
      !modelChoices.value.some((item) => item.value === createModelChoice.value)
    )
      createModelChoice.value = defaultCreateModelChoice();
  },
  { immediate: true },
);
async function edit(row: InterviewSummary, remove = false) {
  await action.run(async () => {
    const detail = await request<SavedInterview>(
      `/api/projects/${props.projectId}/interviews/${row.id}`,
    );
    if (remove) deleting.value = detail;
    else {
      editing.value = detail;
      modelChoice.value = JSON.stringify([detail.provider, detail.model]);
    }
  });
}
async function manage(remove = false) {
  await action.run(async () => {
    const row = remove ? deleting.value : editing.value;
    if (!row) return;
    const choice = modelChoices.value.find(
      (item) => item.value === modelChoice.value,
    );
    if (!remove && !choice) return;
    await request(`/api/projects/${props.projectId}/interviews/${row.id}`, {
      method: "POST",
      body: remove
        ? { action: "delete", revision: row.revision }
        : { action: "model", revision: row.revision, ai: choice!.ai },
      retry: 0,
    });
    editing.value = null;
    deleting.value = null;
    await $queryClient.invalidateQueries({
      queryKey: interviewKeys.project(scope, props.projectId),
    });
  });
}
async function create() {
  const shouldStart = startAfterCreate.value;
  createAttachmentError.value = "";
  let completed: InterviewSummary | null = null;
  await action.run(async () => {
    try {
      if (!createdInterview.value) {
        const created = await request<SavedInterview>(
          `/api/projects/${props.projectId}/interviews`,
          {
            method: "POST",
            body: {
              ...form,
              ...(ticket.value ? { ticketId: ticket.value.id } : {}),
              ...(chosenCreateAi.value ? { ai: chosenCreateAi.value } : {}),
            },
            retry: 0,
          },
        );
        createdInterview.value = {
          id: created.id,
          revision: created.revision,
          mode: created.mode,
          title: created.originalTicket?.subject || created.topic,
          updatedAt: created.updatedAt,
          attachments: created.attachments ?? [],
        };
      }
      const draft = createdInterview.value;
      while (!disposed && stagedFiles.value.length) {
        const item = stagedFiles.value[0]!;
        const formData = new FormData();
        formData.append("revision", String(draft.revision));
        formData.append("requestId", item.id);
        formData.append("file", item.file, item.file.name || "allegato.png");
        const uploaded = await request<{
          revision: number;
          attachments: InterviewAttachment[];
        }>(
          `/api/projects/${props.projectId}/interviews/${draft.id}/attachments`,
          { method: "POST", body: formData, retry: 0 },
        );
        draft.revision = uploaded.revision;
        draft.attachments = uploaded.attachments;
        stagedFiles.value.shift();
      }
      while (!disposed && stagedLinks.value.length) {
        const item = stagedLinks.value[0]!;
        const uploaded = await request<{
          revision: number;
          attachments: InterviewAttachment[];
        }>(
          `/api/projects/${props.projectId}/interviews/${draft.id}/attachments`,
          {
            method: "POST",
            body: {
              revision: draft.revision,
              requestId: item.id,
              kind: "link",
              url: item.url,
              ...(item.name ? { name: item.name } : {}),
            },
            retry: 0,
          },
        );
        draft.revision = uploaded.revision;
        draft.attachments = uploaded.attachments;
        stagedLinks.value.shift();
      }
      if (disposed) return;
      completed = {
        id: createdInterview.value.id,
        connectionId: props.connection.id,
        mode: createdInterview.value.mode,
        title: createdInterview.value.title,
        state: "ready",
        updatedAt: createdInterview.value.updatedAt,
      };
      creating.value = false;
    } finally {
      if (createdInterview.value || completed)
        await $queryClient.invalidateQueries({
          queryKey: interviewKeys.project(scope, props.projectId),
        });
    }
  });
  if (completed && shouldStart) await openInterview(completed);
}
</script>
<template>
  <AppSection class="ds-stack-section" :aria-label="tx('Le mie interviste')">
    <AppNotice
      v-if="list.error.value"
      :trigger="list.error.value"
      :title="formatActionError(list.error.value)"
      color="error"
    />
    <AppNotice
      v-if="
        action.error.value &&
        !creating &&
        !editing &&
        !deleting &&
        !pendingStart
      "
      :trigger="action.error.value"
      :title="action.error.value"
      color="error"
    />
    <USlideover
      :open="!!selected"
      :title="tx('Intervista con Pi')"
      :ui="designUi.slideoverWide"
      :content="{ onInteractOutside: keepInterviewOpen }"
      @update:open="
        (value) => {
          if (!value) select('');
        }
      "
    >
      <template #title>
        <span class="flex items-center ds-gap-related">
          <UIcon name="i-lucide-bot" class="ds-size-icon" aria-hidden="true" />
          {{ tx("Intervista con Pi") }}
        </span>
      </template>
      <template #description>
        <span
          v-if="initialRequest"
          class="block min-w-0 truncate"
          :title="initialRequest"
          >{{ tx("Richiesta iniziale") }}: {{ initialRequest }}</span
        >
        <span v-if="conversationSummary" class="block">
          {{ conversationSummary.questions }}
          {{ tx(conversationSummary.questions === 1 ? "domanda" : "domande") }}
          ·
          {{ conversationSummary.answers }}
          {{ tx(conversationSummary.answers === 1 ? "risposta" : "risposte") }}
        </span>
      </template>
      <template #body
        ><InterviewsConversation
          v-if="selected"
          :key="`${scope}:${projectId}:${selected}`"
          :id="selected"
          :project-id="projectId"
          :prechecked-revision="
            precheckedStart?.id === selected ? precheckedStart.revision : null
          "
          :preaccepted-copy="
            precheckedStart?.id === selected
              ? precheckedStart.acceptAvailableCopy
              : false
          "
          @summary="conversationSummary = $event"
          @context="initialRequest = $event"
          @close="select('')"
          @published="
            async () => {
              await select('');
              await $queryClient.invalidateQueries({
                queryKey: interviewKeys.project(scope, projectId),
              });
            }
          "
      /></template>
    </USlideover>
    <AppModal
      :open="!!editing"
      :busy="action.busy.value"
      size="sm"
      :title="tx('Cambia modello')"
      @update:open="
        (value) => {
          if (!value) editing = null;
        }
      "
    >
      <template #body
        ><div class="ds-stack-field">
          <UFormField :label="tx('Modello per questa intervista')"
            ><AppSelect
              v-model="modelChoice"
              :items="modelChoices"
              class="w-full" /></UFormField
          ><FormAlert :message="action.error.value" /><AppFormActions
            ><UButton
              :loading="action.busy.value"
              :disabled="
                !modelChoices.some((item) => item.value === modelChoice)
              "
              @click="manage()"
              >{{ tx("Salva") }}</UButton
            ></AppFormActions
          >
        </div></template
      >
    </AppModal>
    <AppConfirmModal
      :open="!!deleting"
      :title="tx('Elimina intervista')"
      :body="
        tx(
          'La conversazione sarà eliminata da ForgIA. I ticket esterni rimangono invariati.',
        )
      "
      :confirmation-text="tx('ELIMINA')"
      :confirm-label="tx('Elimina')"
      :cancel-label="tx('Annulla')"
      :busy="action.busy.value"
      :error="action.error.value"
      @update:open="
        (value) => {
          if (!value) deleting = null;
        }
      "
      @confirm="manage(true)"
    />
    <InterviewsStaleSourcesModal
      :open="!!pendingStart"
      :sources="pendingStart?.sourceCheck ?? []"
      :busy="action.busy.value"
      :error="action.error.value"
      @update:open="!$event && (pendingStart = null)"
      @confirm="confirmStart"
    />
    <AppDataTable
      fixed
      :data="
        list.error.value
          ? []
          : (list.data.value?.items || []).filter(
              (item) =>
                item.connectionId === connection.id &&
                (!statusFilter.length || statusFilter.includes(item.state)),
            )
      "
      :loading="list.isPending.value"
      :search="false"
      :caption="tx('Le mie interviste')"
      :columns="[
        {
          accessorKey: 'title',
          header: tx('Richiesta'),
          meta: { class: { th: 'ds-column-request' } },
        },
        {
          accessorKey: 'state',
          header: tx('Stato'),
          meta: { class: { th: 'ds-column-status' } },
        },
        {
          accessorKey: 'updatedAt',
          header: tx('Aggiornato'),
          meta: { class: { th: 'ds-column-updated' } },
        },
        {
          id: 'actions',
          header: tx('Azioni'),
          meta: { class: { th: 'ds-column-actions' } },
        },
      ]"
    >
      <template #filters>
        <h3 class="ds-type-component ds-font-semibold">
          {{ tx("Le mie interviste") }}
        </h3>
        <AppSelect
          v-model="statusFilter"
          :filter-label="tx('Stato')"
          multiple
          :placeholder="tx('Tutti gli stati')"
          :items="statusOptions"
          :aria-label="tx('Stato delle interviste')"
          class="w-full sm:ds-w-filter"
        />
        <span class="min-w-0 flex-1" />
        <slot name="actions" />
      </template>
      <template #title-cell="{ row }">
        <div class="min-w-0 ds-stack-micro">
          <UButton
            variant="link"
            color="neutral"
            class="ds-inline-link min-w-0 max-w-full text-left whitespace-normal ds-font-semibold"
            :disabled="action.busy.value && row.original.state === 'ready'"
            @click="openInterview(row.original)"
            ><span
              class="min-w-0 break-words ds-clamp-2"
              :title="row.original.title"
              >{{ row.original.title }}</span
            ></UButton
          >
          <div class="ds-type-metadata ds-text-muted break-words">
            {{
              tx(
                row.original.mode === "new"
                  ? "Richiesta libera"
                  : "Ticket esistente",
              )
            }}
          </div>
        </div>
      </template>
      <template #state-cell="{ row }"
        ><AppStatusBadge
          :icon="
            {
              ready: 'i-lucide-circle-play',
              running: 'i-lucide-loader-circle',
              question: 'i-lucide-message-circle-question',
              proposal: 'i-lucide-file-check',
              publishing: 'i-lucide-upload',
              published: 'i-lucide-circle-check',
              uncertain: 'i-lucide-circle-alert',
            }[row.original.state]
          "
          :status="interviewStatusColors[row.original.state]"
          >{{ tx(interviewStatusLabels[row.original.state]) }}</AppStatusBadge
        ></template
      >
      <template #actions-cell="{ row }"
        ><AppTableActions
          :items="[
            ...(row.original.state === 'ready'
              ? [
                  {
                    label: tx('Cambia modello'),
                    icon: 'i-lucide-settings-2',
                    disabled: action.busy.value,
                    onSelect: () => edit(row.original),
                  },
                ]
              : []),
            {
              label:
                row.original.state === 'ready'
                  ? tx('Avvia intervista')
                  : tx('Apri intervista'),
              icon:
                row.original.state === 'ready'
                  ? 'i-lucide-play'
                  : 'i-lucide-messages-square',
              disabled: action.busy.value && row.original.state === 'ready',
              onSelect: () => openInterview(row.original),
            },
            {
              label: tx('Elimina intervista'),
              icon: 'i-lucide-trash-2',
              disabled:
                action.busy.value ||
                ['running', 'publishing'].includes(row.original.state),
              onSelect: () => edit(row.original, true),
            },
          ]"
      /></template>
      <template #updatedAt-cell="{ row }">{{
        formatDate(row.original.updatedAt)
      }}</template>
    </AppDataTable>
    <AppModal
      v-model:open="creating"
      :size="ticket ? 'sm' : 'md'"
      :title="
        ticket ? tx('Intervista sul ticket') : tx('Nuovo ticket con intervista')
      "
      :busy="action.busy.value"
    >
      <template #body>
        <UForm
          :state="{
            ...form,
            ...(ticket ? { ticketId: ticket.id } : {}),
            ...(chosenCreateAi ? { ai: chosenCreateAi } : {}),
          }"
          :schema="localizedSchema(interviewCreateSchema)"
          class="ds-stack-field"
          @submit="create"
        >
          <p v-if="ticket" class="break-words">
            {{ `#${ticket.id} ${ticket.subject}` }}
          </p>
          <UFormField
            v-else
            name="topic"
            :label="tx('Esigenza da chiarire')"
            required
            ><AppTextarea
              v-model="form.topic"
              autofocus
              :placeholder="
                tx(
                  'Descrivi il problema, il comportamento atteso o la funzionalità da realizzare…',
                )
              "
              :maxlength="8000"
              :rows="5"
              :disabled="action.busy.value || !!createdInterview"
              class="w-full"
              @paste="onCreateTopicPaste"
          /></UFormField>
          <UFormField v-if="modelChoices.length" :label="tx('Modello AI')">
            <AppSelect
              v-model="createModelChoice"
              :items="modelChoices"
              :disabled="action.busy.value || !!createdInterview"
              class="w-full"
            />
          </UFormField>
          <UButton
            v-else
            to="/integrazioni"
            color="neutral"
            variant="outline"
            >{{ tx("Collega il tuo account AI in Integrazioni") }}</UButton
          >
          <USwitch
            v-if="projectKnowledge.data.value?.enabledCount"
            v-model="form.useProjectKnowledge"
            :label="
              tx('Includi knowledge di progetto ({value0} attivi)', {
                value0: projectKnowledge.data.value.enabledCount,
              })
            "
            :disabled="action.busy.value || !!createdInterview"
          />
          <div class="ds-stack-related">
            <input
              ref="createAttachmentPicker"
              type="file"
              :accept="createAttachmentAccept"
              class="sr-only"
              @change="onCreateAttachmentSelected"
            />
            <div class="flex flex-wrap items-center ds-gap-related">
              <AppIconAction
                icon="i-lucide-paperclip"
                small-icon
                color="neutral"
                :disabled="action.busy.value || stagedCount >= 10"
                @click="createAttachmentPicker?.click()"
                >{{ tx("Allega file") }}</AppIconAction
              >
              <AppIconAction
                icon="i-lucide-link"
                small-icon
                color="neutral"
                :disabled="action.busy.value || stagedCount >= 10"
                @click="
                  addingCreateLink = !addingCreateLink;
                  createAttachmentError = '';
                "
                >{{ tx("Aggiungi link") }}</AppIconAction
              >
              <span
                v-if="!createModelSupportsImages"
                class="ds-type-metadata ds-text-muted"
              >
                {{
                  tx(
                    "Il modello selezionato non supporta immagini: puoi allegare file testuali e link.",
                  )
                }}
              </span>
            </div>
            <p
              v-if="hasUnsupportedStagedImages"
              role="status"
              class="ds-type-metadata ds-text-warning"
            >
              {{ tx("Il modello selezionato non supporta immagini.") }}
            </p>
            <div
              v-if="addingCreateLink"
              class="ds-stack-field ds-radius-container ds-outline ds-border ds-p-field"
            >
              <UFormField :label="tx('URL del riferimento')" required>
                <AppInput
                  v-model="createLinkUrl"
                  type="url"
                  :placeholder="tx('https://esempio.it/specifica')"
                  :disabled="action.busy.value"
                  class="w-full"
                />
              </UFormField>
              <UFormField :label="tx('Etichetta facoltativa')">
                <AppInput
                  v-model="createLinkName"
                  :placeholder="tx('Mockup o documentazione')"
                  :disabled="action.busy.value"
                  class="w-full"
                />
              </UFormField>
              <AppFormActions>
                <UButton
                  type="button"
                  color="neutral"
                  variant="outline"
                  size="sm"
                  :disabled="action.busy.value"
                  @click="addingCreateLink = false"
                  >{{ tx("Annulla") }}</UButton
                >
                <UButton
                  type="button"
                  size="sm"
                  :disabled="action.busy.value"
                  @click="addCreateLink"
                  >{{ tx("Salva link") }}</UButton
                >
              </AppFormActions>
            </div>
            <div
              v-for="(item, index) in stagedFiles"
              :key="item.id"
              class="flex items-center justify-between ds-gap-related"
            >
              <div class="flex min-w-0 items-center ds-gap-related">
                <UIcon
                  :name="
                    item.file.type.startsWith('image/')
                      ? 'i-lucide-image'
                      : 'i-lucide-file-text'
                  "
                  class="ds-size-icon-small shrink-0 ds-text-muted"
                  aria-hidden="true"
                />
                <span class="ds-type-metadata truncate">{{
                  item.file.name || "allegato.png"
                }}</span>
                <span class="ds-type-metadata ds-text-muted shrink-0">{{
                  formatCreateFileSize(item.file.size)
                }}</span>
              </div>
              <AppIconAction
                icon="i-lucide-trash-2"
                small-icon
                color="neutral"
                :disabled="action.busy.value"
                @click="stagedFiles.splice(index, 1)"
                >{{ tx("Rimuovi allegato") }}</AppIconAction
              >
            </div>
            <div
              v-for="(item, index) in stagedLinks"
              :key="item.id"
              class="flex items-center justify-between ds-gap-related"
            >
              <div class="flex min-w-0 items-center ds-gap-related">
                <UIcon
                  name="i-lucide-link"
                  class="ds-size-icon-small shrink-0 ds-text-muted"
                  aria-hidden="true"
                />
                <span class="ds-type-metadata truncate">{{
                  item.name || item.url
                }}</span>
              </div>
              <AppIconAction
                icon="i-lucide-trash-2"
                small-icon
                color="neutral"
                :disabled="action.busy.value"
                @click="stagedLinks.splice(index, 1)"
                >{{ tx("Rimuovi allegato") }}</AppIconAction
              >
            </div>
          </div>
          <p
            v-if="createdInterview"
            role="status"
            class="ds-type-body ds-text-muted"
          >
            {{
              tx(
                "L’intervista è già salvata. Riprova per completare gli allegati rimasti.",
              )
            }}
          </p>
          <FormAlert :message="createAttachmentError || action.error.value" />
          <AppFormActions>
            <UButton
              type="button"
              color="neutral"
              variant="outline"
              :disabled="action.busy.value"
              @click="creating = false"
              >{{ tx("Annulla") }}</UButton
            >
            <UButton
              type="submit"
              color="neutral"
              variant="outline"
              :loading="action.busy.value && !startAfterCreate"
              :disabled="
                action.busy.value ||
                !connection.hasCredential ||
                !chosenCreateAi ||
                hasUnsupportedStagedImages
              "
              @click="startAfterCreate = false"
              >{{ tx("Prepara intervista") }}</UButton
            >
            <UButton
              type="submit"
              :loading="action.busy.value && startAfterCreate"
              :disabled="
                action.busy.value ||
                !connection.hasCredential ||
                !chosenCreateAi ||
                hasUnsupportedStagedImages
              "
              @click="startAfterCreate = true"
              >{{ tx("Avvia intervista") }}</UButton
            >
          </AppFormActions>
        </UForm>
      </template>
    </AppModal>
  </AppSection>
</template>
