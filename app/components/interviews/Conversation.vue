<script setup lang="ts">
const { designUi } = useDesignSystem();
import { aiOptions } from "~/queries/ai";
import { aiProviderSchema, aiModelChoices } from "#shared/schemas/ai";
import { useQuery } from "@tanstack/vue-query";
import { interviewOptions, interviewKeys } from "~/queries/interviews";
import {
  interviewCommandSchema,
  type InterviewAttachment,
  type InterviewCommand,
  type SavedInterview,
} from "#shared/schemas/saved-interviews";
import { formatActionError } from "~/utils/errors";
import { interviewCounts } from "~/utils/interview-counts";
const emit = defineEmits<{
  published: [];
  close: [];
  context: [title: string | null];
  summary: [summary: { questions: number; answers: number } | null];
}>();
const props = defineProps<{
  projectId: string;
  id: string;
  consolidateSubtasks: boolean;
  precheckedRevision?: number | null;
  preacceptedCopy?: boolean;
}>();

const { tx, locale, localizedSchema, formatDate } = useAppLocale();
const { identity } = useIdentity();
const formatTokens = (value: number) =>
  new Intl.NumberFormat(locale.value).format(value);
const request = useOrganizationFetch(),
  scope = useOrganizationScope();
const { $queryClient } = useNuxtApp();
const action = useAction();
const query = useQuery(
  computed(() => ({
    ...interviewOptions(request, scope, props.projectId, props.id),
    refetchInterval: (entry: { state: { data?: SavedInterview } }) =>
      action.busy.value ||
      ["running", "publishing"].includes(entry.state.data?.state || "")
        ? 2000
        : false,
  })),
);
const data = query.data;
watch(
  [data, query.error],
  ([value, error]) => {
    emit(
      "context",
      value && !error
        ? value.mode === "new"
          ? value.topic
          : value.originalTicket?.subject || null
        : null,
    );
  },
  { immediate: true },
);
const ai = useQuery(aiOptions(request, scope));
const subscriptionSupported = computed(
  () => aiProviderSchema.safeParse(data.value?.provider).success,
);
const modelChoices = computed(() => aiModelChoices(ai.data.value?.items ?? []));
const chosenChoice = computed(() =>
  modelChoices.value.find(
    (item) =>
      item.ai.provider === data.value?.provider &&
      item.ai.model === data.value?.model,
  ),
);
const chosenModel = computed(() => chosenChoice.value?.value);
const modelSupportsImages = computed(
  () => chosenChoice.value?.supportsImages !== false,
);
const hasUnsupportedImages = computed(
  () =>
    !modelSupportsImages.value &&
    !!data.value?.attachments?.some((item) => item.kind === "image"),
);
const attachmentPicker = useTemplateRef<HTMLInputElement>("attachmentPicker");
const publicationStarted = computed(
  () => !!data.value?.output?.publishedTickets?.length,
);
const canEditAttachments = computed(
  () =>
    !publicationStarted.value &&
    ["ready", "question", "proposal"].includes(data.value?.state || ""),
);
const sentAttachmentIds = computed(
  () =>
    new Set(
      (data.value?.history || []).flatMap((item) =>
        (item.attachments ?? []).map((att) => att.id),
      ),
    ),
);
const pendingAttachments = computed(() =>
  (data.value?.attachments || []).filter(
    (item) => !sentAttachmentIds.value.has(item.id),
  ),
);
const activeAttachmentIds = computed(
  () => new Set((data.value?.attachments || []).map((item) => item.id)),
);
const publishedProposal = computed(() =>
  data.value?.state === "published" &&
  data.value.output?.reply.kind === "proposal"
    ? data.value.output.reply
    : null,
);
const publishedLinks = computed(() => {
  if (data.value?.state !== "published") return [];
  if (data.value.output?.publishedTickets?.length)
    return data.value.output.publishedTickets;
  return data.value.publishedTicket ? [data.value.publishedTicket] : [];
});
const attachmentAccept = computed(() =>
  modelSupportsImages.value
    ? ".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp,.txt,.log,.md,.json,.csv,.xml,.yaml,.yml"
    : ".txt,.log,.md,.json,.csv,.xml,.yaml,.yml",
);
function formatAttachmentSize(sizeBytes: number) {
  if (!sizeBytes) return "";
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${Math.round(sizeBytes / 1024)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}
async function syncAttachmentsResult(
  result: {
    revision: number;
    attachments: InterviewAttachment[];
  },
  removed = false,
) {
  const current = $queryClient.getQueryData<SavedInterview>(
    interviewKeys.detail(scope, props.projectId, props.id),
  );
  if (current) {
    const markDirty = removed || current.state === "proposal";
    $queryClient.setQueryData(
      interviewKeys.detail(scope, props.projectId, props.id),
      {
        ...current,
        revision: result.revision,
        attachments: result.attachments,
        output:
          current.output && markDirty
            ? { ...current.output, contextDirty: true }
            : current.output,
      },
    );
  }
  await $queryClient.invalidateQueries({
    queryKey: interviewKeys.detail(scope, props.projectId, props.id),
  });
}
async function uploadAttachmentFile(file: File) {
  if (!data.value || busy.value || !canEditAttachments.value) return;
  if (!modelSupportsImages.value && file.type.startsWith("image/")) {
    action.error.value = tx("Il modello selezionato non supporta immagini.");
    return;
  }
  const formData = new FormData();
  formData.append("revision", String(data.value.revision));
  formData.append("file", file, file.name || "allegato.png");
  phase.value = tx("Caricamento allegato…");
  await action.run(async () => {
    const result = await request<{
      revision: number;
      attachments: InterviewAttachment[];
    }>(`/api/projects/${props.projectId}/interviews/${props.id}/attachments`, {
      method: "POST",
      body: formData,
      retry: 0,
    });
    await syncAttachmentsResult(result);
  });
}
function onAttachmentSelected(event: Event) {
  const inputEl = event.target as HTMLInputElement;
  const file = inputEl.files?.[0];
  inputEl.value = "";
  if (file) void uploadAttachmentFile(file);
}
function onDropAttachment(event: DragEvent) {
  const files = event.dataTransfer?.files;
  if (!files?.length) return;
  event.preventDefault();
  if (!canEditAttachments.value || busy.value) return;
  if (files.length !== 1) {
    action.error.value = tx("Trascina un solo file alla volta.");
    return;
  }
  void uploadAttachmentFile(files[0]!);
}
function onPasteAttachment(event: ClipboardEvent) {
  if (!canEditAttachments.value || busy.value) return;
  const file = [...(event.clipboardData?.files || [])].find((item) =>
    item.type.startsWith("image/"),
  );
  if (!file) return;
  event.preventDefault();
  void uploadAttachmentFile(file);
}
async function deleteAttachment(attachmentId: string) {
  if (!data.value || busy.value || !canEditAttachments.value) return;
  const wasAnalyzed = sentAttachmentIds.value.has(attachmentId);
  phase.value = tx("Rimozione allegato…");
  await action.run(async () => {
    const result = await request<{
      revision: number;
      attachments: InterviewAttachment[];
    }>(
      `/api/projects/${props.projectId}/interviews/${props.id}/attachments/${attachmentId}?revision=${data.value!.revision}`,
      { method: "DELETE", retry: 0 },
    );
    await syncAttachmentsResult(result, wasAnalyzed);
  });
}
async function changeModel(value: string) {
  const choice = modelChoices.value.find((item) => item.value === value);
  if (choice && data.value && !busy.value) {
    await command({
      action: "model",
      revision: data.value.revision,
      ai: choice.ai,
    });
  }
}
const tab = ref("questions");
const hasProposal = ref(false);
const phase = ref("");
const pendingTurn = ref<{
  answer: string;
  contextOnly: boolean;
  revision: number;
  submittedAt: string;
} | null>(null);
const turnInProgress = ref(false);
const proposePending = ref(false);
const streamText = ref("");
const streamTool = ref("");
const streamStage = ref("");
const streamQueuePosition = ref<number | undefined>(undefined);
let streamAbort: AbortController | null = null;
let streamActive = false;
function stopStream(clear = true) {
  streamAbort?.abort();
  streamAbort = null;
  streamActive = false;
  if (clear) {
    streamText.value = "";
    streamTool.value = "";
    streamStage.value = "";
    streamQueuePosition.value = undefined;
  }
}
function formatStreamTool(tool: string, detail?: string) {
  switch (tool) {
    case "read":
      return detail
        ? tx("Lettura di {value0}…", { value0: detail })
        : tx("Lettura file del repository…");
    case "grep":
      return detail
        ? tx("Ricerca nel codice ({value0})…", { value0: detail })
        : tx("Ricerca nel codice…");
    case "find":
      return detail
        ? tx("Esplorazione file ({value0})…", { value0: detail })
        : tx("Esplorazione dei file…");
    case "ls":
      return detail
        ? tx("Elenco cartella {value0}…", { value0: detail })
        : tx("Elenco dei file…");
    case "fetch_url":
      return detail
        ? tx("Lettura pagina {value0}…", { value0: detail })
        : tx("Lettura pagina web…");
    case "propose_ticket":
      return tx("Preparazione della proposta ticket…");
    default:
      return "";
  }
}
function applyStreamPayload(raw: string) {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!payload || typeof payload !== "object") return false;
  const event = payload as {
    type?: string;
    stage?: string;
    queuePosition?: number;
    delta?: string;
    tool?: string;
    detail?: string;
  };
  if (event.type === "stage" && event.stage) {
    streamStage.value = event.stage;
    streamQueuePosition.value =
      event.stage === "queued" ? event.queuePosition : undefined;
  } else if (event.type === "text" && event.delta) {
    streamText.value += event.delta;
  } else if (event.type === "tool" && event.tool) {
    streamStage.value = "thinking";
    streamTool.value = formatStreamTool(event.tool, event.detail);
  } else if (event.type === "done" || event.type === "error") {
    return true;
  }
  return false;
}
async function connectStream() {
  if (!import.meta.client || streamActive) return;
  streamActive = true;
  const controller = new AbortController();
  streamAbort = controller;
  try {
    const orgId = identity.value?.organizationId;
    const response = await fetch(
      `/api/projects/${props.projectId}/interviews/${props.id}/stream`,
      {
        headers: orgId ? { "x-forgia-organization": orgId } : undefined,
        signal: controller.signal,
      },
    );
    if (!response.ok || !response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() || "";
        for (const block of blocks) {
          for (const line of block.split("\n")) {
            if (!line.startsWith("data:")) continue;
            if (applyStreamPayload(line.slice(5).trim())) return;
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  } catch {
    /* stream closes gracefully on abort or completion */
  } finally {
    if (streamAbort === controller) {
      streamAbort = null;
      streamActive = false;
    }
  }
}
const answer = ref(""),
  additional = ref(""),
  editingIndex = ref<number | null>(null),
  editedAnswer = ref(""),
  contextPending = ref(false),
  analysisOnlyPending = ref(false),
  checked = ref(false),
  acceptAvailableCopy = ref(false),
  confirmingStaleSources = ref(false);
const displayedAnswer = computed({
  get: () =>
    turnInProgress.value || data.value?.state === "running" ? "" : answer.value,
  set: (value: string) => {
    answer.value = value;
  },
});
const displayedAdditional = computed({
  get: () =>
    (turnInProgress.value || data.value?.state === "running") &&
    (pendingTurn.value?.contextOnly || data.value?.output?.pendingContext)
      ? ""
      : additional.value,
  set: (value: string) => {
    additional.value = value;
  },
});
const sourcesNeedConsent = computed(() =>
  data.value?.sourceCheck?.some((source) => source.freshness !== "current"),
);
function closeStaleSourcesModal(open: boolean) {
  confirmingStaleSources.value = open;
  if (open) return;
  if (!acceptAvailableCopy.value) {
    checked.value = false;
    proposePending.value = false;
    if (data.value?.state === "ready") emit("close");
  }
}
function confirmStaleSources() {
  confirmingStaleSources.value = false;
  acceptAvailableCopy.value = true;
  if (proposePending.value) {
    proposePending.value = false;
    void proposeNow();
  } else void turn(contextPending.value, analysisOnlyPending.value);
}
const busy = computed(
  () =>
    turnInProgress.value ||
    action.busy.value ||
    ["running", "publishing"].includes(data.value?.state || ""),
);
watch(
  () => data.value?.state,
  (state) => {
    if (state === "running") void connectStream();
    else if (!turnInProgress.value) stopStream();
  },
  { immediate: true },
);
watch(
  [() => data.value?.draftAnswer, () => data.value?.output?.pendingContext],
  ([value, pending], previous) => {
    if (value && pending) additional.value = value;
    else if (value) answer.value = value;
    else if (previous?.[0]) {
      if (previous[1] && additional.value === previous[0])
        additional.value = "";
      else if (!previous[1] && answer.value === previous[0]) answer.value = "";
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  stopStream();
  answer.value = "";
  additional.value = "";
  editedAnswer.value = "";
});
const turnFailureKind = ref<"busy" | "other" | null>(null);
const actionNoticeTrigger = ref(0);
const readyAttempted = ref(false);
const lastTurnArgs = ref<
  | { kind: "turn"; contextOnly: boolean; analysisOnly: boolean }
  | { kind: "propose" }
  | null
>(null);
function isBusyError(cause: unknown) {
  if (!cause || typeof cause !== "object") return false;
  const failure = cause as {
    statusCode?: unknown;
    status?: unknown;
    data?: unknown;
  };
  if (Number(failure.statusCode || failure.status) === 429) return true;
  if (failure.data && typeof failure.data === "object") {
    const dataRecord = failure.data as {
      code?: unknown;
      data?: { code?: unknown };
    };
    return (
      dataRecord.code === "runtime-busy" ||
      dataRecord.data?.code === "runtime-busy"
    );
  }
  return false;
}
function commandPhase(actionName: InterviewCommand["action"]) {
  if (actionName === "check") return "Verifica dei repository…";
  if (actionName === "turn" || actionName === "propose")
    return "Preparazione dell’agente Pi…";
  if (actionName === "publish") return "Pubblicazione del ticket…";
  return "";
}
function applyTurnResult(
  input: InterviewCommand,
  result: SavedInterview,
  consumedAnswer: string | false | undefined,
) {
  if (input.action === "check") {
    checked.value = true;
    acceptAvailableCopy.value = false;
    return;
  }
  if (input.action !== "turn" && input.action !== "propose") return;
  stopStream();
  checked.value = false;
  acceptAvailableCopy.value = false;
  readyAttempted.value = false;
  if (input.action === "turn") {
    if (input.contextOnly) {
      if (input.answer) additional.value = "";
      if (consumedAnswer) answer.value = "";
    } else answer.value = "";
  }
  if (result.state === "proposal") tab.value = "proposal";
}
async function command(input: InterviewCommand) {
  const consumedAnswer =
    input.action === "turn" &&
    input.contextOnly &&
    (data.value?.output?.pendingContext
      ? data.value.output.priorDraft
      : data.value?.draftAnswer);
  turnFailureKind.value = null;
  phase.value = commandPhase(input.action);
  const streamTimer =
    import.meta.client &&
    (input.action === "turn" || input.action === "propose")
      ? setTimeout(() => {
          void connectStream();
        }, 400)
      : undefined;
  await action.run(async () => {
    let result: SavedInterview;
    try {
      result = await request<SavedInterview>(
        `/api/projects/${props.projectId}/interviews/${props.id}`,
        { method: "POST", body: input, retry: 0, timeout: 620000 },
      );
    } catch (cause) {
      if (
        input.action === "turn" ||
        input.action === "propose" ||
        input.action === "check"
      )
        turnFailureKind.value = isBusyError(cause) ? "busy" : "other";
      throw cause;
    } finally {
      if (streamTimer) clearTimeout(streamTimer);
    }
    $queryClient.setQueryData(
      interviewKeys.detail(scope, props.projectId, props.id),
      result,
    );
    applyTurnResult(input, result, consumedAnswer);
    if (
      input.action === "publish" &&
      result.mode === "new" &&
      result.state === "published"
    ) {
      emit("published");
      await $queryClient.invalidateQueries({
        queryKey: ["ticketing", scope, props.projectId],
      });
      return;
    }
    await $queryClient.invalidateQueries({
      queryKey: interviewKeys.project(scope, props.projectId),
    });
    if (input.action === "publish")
      await $queryClient.invalidateQueries({
        queryKey: ["ticketing", scope, props.projectId],
      });
  });
  if (action.error.value) {
    stopStream();
    actionNoticeTrigger.value++;
    checked.value = false;
    acceptAvailableCopy.value = false;
    await query.refetch();
    if (data.value?.state === "ready") readyAttempted.value = true;
  }
}
async function ensureCheckedSources() {
  if (!data.value) return false;
  if (!checked.value) {
    await command({ action: "check", revision: data.value.revision });
    if (action.error.value || !data.value) return false;
  }
  if (sourcesNeedConsent.value && !acceptAvailableCopy.value) {
    confirmingStaleSources.value = true;
    return false;
  }
  return true;
}
async function turn(contextOnly = false, analysisOnly = false) {
  if (!data.value || busy.value) return;
  lastTurnArgs.value = { kind: "turn", contextOnly, analysisOnly };
  proposePending.value = false;
  turnFailureKind.value = null;
  contextPending.value = contextOnly;
  analysisOnlyPending.value = analysisOnly;
  const submitted = contextOnly
    ? analysisOnly
      ? ""
      : additional.value
    : answer.value;
  pendingTurn.value = {
    answer: submitted,
    contextOnly,
    revision: data.value.revision,
    submittedAt: new Date().toISOString(),
  };
  turnInProgress.value = true;
  try {
    if (!(await ensureCheckedSources()) || !data.value) return;
    pendingTurn.value.revision = data.value.revision;
    await command({
      action: "turn",
      revision: data.value.revision,
      answer: submitted,
      contextOnly,
      acceptAvailableCopy: acceptAvailableCopy.value,
    });
  } finally {
    pendingTurn.value = null;
    turnInProgress.value = false;
  }
}
async function proposeNow() {
  if (!data.value || busy.value) return;
  lastTurnArgs.value = { kind: "propose" };
  proposePending.value = true;
  turnFailureKind.value = null;
  turnInProgress.value = true;
  try {
    if (!(await ensureCheckedSources()) || !data.value) return;
    proposePending.value = false;
    await command({
      action: "propose",
      revision: data.value.revision,
      acceptAvailableCopy: acceptAvailableCopy.value,
    });
  } finally {
    turnInProgress.value = false;
  }
}
function retryLastTurn() {
  if (!data.value || busy.value) return;
  const args = lastTurnArgs.value;
  if (args?.kind === "propose") void proposeNow();
  else
    void turn(
      args?.kind === "turn" ? args.contextOnly : false,
      args?.kind === "turn" ? args.analysisOnly : false,
    );
}
async function saveAnswer(index: number) {
  if (!data.value || !editedAnswer.value.trim() || busy.value) return;
  await command({
    action: "editAnswer",
    revision: data.value.revision,
    index,
    answer: editedAnswer.value,
  });
  if (!action.error.value) {
    editingIndex.value = null;
    editedAnswer.value = "";
    checked.value = false;
    await turn(true, true);
  }
}
const progressLabel = computed(() => {
  if (
    (!turnInProgress.value || !phase.value) &&
    data.value?.state !== "running"
  )
    return "";
  if (phase.value === "Verifica dei repository…")
    return tx("Verifica dei repository…");
  const activeStage = streamStage.value || data.value?.progress || "";
  const activePos =
    streamStage.value === "queued"
      ? streamQueuePosition.value
      : data.value?.queuePosition;
  if (activeStage === "queued") {
    return activePos
      ? tx(
          "Tutti gli agenti AI sono occupati. Richiesta in coda (posizione {value0})…",
          { value0: activePos },
        )
      : tx(
          "Tutti gli agenti AI sono occupati. Richiesta in coda, in attesa di un agente libero…",
        );
  }
  if (streamTool.value) return streamTool.value;
  const mapped = (
    {
      creating: tx("Creazione del container…"),
      reusing: tx("Riutilizzo del container…"),
      starting: tx("Avvio dell’agente Pi…"),
      thinking: tx("Pi sta analizzando il codice e preparando la risposta…"),
      completed: tx("Salvataggio della risposta…"),
    } as Record<string, string>
  )[activeStage];
  return (
    mapped ||
    (phase.value ? tx(phase.value) : tx("Preparazione dell’agente Pi…"))
  );
});
const showingPendingTurn = computed(
  () =>
    data.value?.state === "running" ||
    (!!pendingTurn.value && turnInProgress.value),
);
watch(
  () =>
    data.value
      ? interviewCounts(
          data.value,
          turnInProgress.value ? pendingTurn.value : null,
        )
      : null,
  (summary) => emit("summary", summary),
  { immediate: true },
);
const pendingQuestion = computed(() =>
  showingPendingTurn.value && data.value?.output?.reply.kind === "question"
    ? data.value.output.reply.question
    : "",
);
const pendingQuestionAnswered = computed(() => {
  if (!data.value) return false;
  if (data.value.state === "running")
    return !!(
      data.value.output?.pendingContext
        ? data.value.output.priorDraft
        : data.value.draftAnswer
    )?.trim();
  return !!(
    pendingTurn.value?.contextOnly
      ? data.value.output?.priorDraft || data.value.draftAnswer
      : pendingTurn.value?.answer
  )?.trim();
});
const pendingMessages = computed(() => {
  if (!showingPendingTurn.value || !data.value) return [];
  const inFlight = data.value.state === "running";
  const isContext = inFlight
    ? !!data.value.output?.pendingContext
    : !!pendingTurn.value?.contextOnly;
  const current = inFlight ? data.value.draftAnswer : pendingTurn.value?.answer;
  const previous = isContext ? data.value.output?.priorDraft : "";
  return [
    { text: previous, time: data.value.output?.priorDraftAt },
    {
      text: current,
      time: inFlight
        ? data.value.output?.pendingAnswerAt
        : pendingTurn.value?.submittedAt,
    },
  ].filter(
    (value): value is { text: string; time: string | undefined } =>
      !!value.text,
  );
});
watch(
  () => data.value?.state,
  (state) => {
    if (state === "proposal") {
      hasProposal.value = true;
      tab.value = "proposal";
    } else if (state === "uncertain") {
      hasProposal.value = true;
    } else if (state === "question") tab.value = "questions";
  },
  { immediate: true },
);
let started = false;
watch(
  () => data.value?.state,
  (state) => {
    if (!started && state === "ready" && data.value) {
      started = true;
      if (props.precheckedRevision === data.value.revision) {
        checked.value = true;
        acceptAvailableCopy.value = !!props.preacceptedCopy;
      }
      void turn();
    }
  },
  { immediate: true },
);
</script>
<template>
  <div class="min-w-0 ds-stack-section" :aria-busy="busy">
    <AppNotice
      v-if="query.error.value"
      :trigger="query.error.value"
      :title="formatActionError(query.error.value)"
      color="error"
    />
    <AppNotice
      :trigger="actionNoticeTrigger"
      color="error"
      :title="turnFailureKind === 'busy' ? tx('Agenti AI occupati') : undefined"
      :description="action.error.value"
      :actions="
        turnFailureKind && lastTurnArgs && !busy
          ? [{ label: tx('Riprova'), onClick: () => retryLastTurn() }]
          : undefined
      "
    />
    <template v-if="data && !query.error.value">
      <p v-if="data.exclusions" class="ds-type-metadata ds-text-muted">
        {{
          data.exclusions.capturedAt
            ? tx(
                "Esclusioni AI conservate all’avvio del {value0}. Le modifiche successive valgono per le nuove interviste.",
                { value0: formatDate(data.exclusions.capturedAt) },
              )
            : tx(
                "Questa intervista precede le esclusioni AI e conserva il contesto e le regole precedenti. Avvia una nuova intervista per usare le protezioni correnti.",
              )
        }}
      </p>
      <UTabs
        class="w-full min-w-0 ds-sticky-tabs"
        :ui="designUi.tabs"
        v-if="data.output?.reply.kind === 'proposal'"
        v-model="tab"
        :items="[
          { label: tx('Domande'), value: 'questions' },
          { label: tx('Ticket proposto'), value: 'proposal' },
        ]"
        :content="false"
      >
        <template #trailing="{ item }">
          <UIcon
            v-if="item.value === 'proposal' && data.state === 'uncertain'"
            name="i-lucide-circle-question-mark"
            class="ds-size-icon ds-text-warning shrink-0"
            aria-hidden="true"
          />
        </template>
      </UTabs>
      <details
        v-if="
          data.mode === 'existing' && data.originalTicket && tab === 'questions'
        "
        class="ds-stack-field"
      >
        <summary class="cursor-pointer ds-font-semibold">
          {{ tx("Richiesta iniziale") }}
        </summary>
        <UButton
          variant="link"
          color="neutral"
          :to="data.originalTicket.url"
          target="_blank"
          rel="noopener noreferrer"
          icon="i-lucide-external-link"
          >{{ data.originalTicket.subject }}</UButton
        >
        <AppMarkdown
          v-if="data.originalTicket.description"
          :text="data.originalTicket.description"
        />
        <div
          v-if="data.originalTicket.comments?.length"
          class="ds-mt-field ds-stack-related"
        >
          <p class="ds-type-metadata ds-font-semibold ds-text-muted">
            {{ tx("Commenti") }}
          </p>
          <div
            v-for="(comment, index) in data.originalTicket.comments"
            :key="index"
            class="ds-stack-micro"
          >
            <p
              v-if="comment.author || comment.createdAt"
              class="ds-type-metadata ds-text-muted"
            >
              <template v-if="comment.author">{{
                comment.author
              }}</template><template v-if="comment.author && comment.createdAt">
                · </template
              ><template v-if="comment.createdAt">{{
                formatDate(comment.createdAt)
              }}</template>
            </p>
            <AppMarkdown :text="comment.body" />
          </div>
        </div>
      </details>
      <div
        v-show="tab === 'questions' || data.state === 'running'"
        class="ds-timeline"
      >
        <div v-if="data.history.length" :aria-label="tx('Domande e risposte')">
          <div
            v-for="(item, index) in data.history"
            :key="index"
            class="ds-timeline-entry ds-stack-related"
            :class="{
              'ds-timeline-entry-end':
                index === data.history.length - 1 &&
                data.output?.reply.kind !== 'question',
            }"
          >
            <InterviewsAssistantMessage
              v-if="item.kind !== 'note'"
              :message="item.question"
              :time="item.questionAt"
            />
            <div v-if="editingIndex === index" class="flex ds-gap-related">
              <div class="min-w-0 flex-1 ds-stack-field">
                <div class="flex items-center justify-between ds-gap-related">
                  <p
                    class="flex items-center ds-gap-related ds-type-body ds-font-semibold"
                  >
                    <UIcon
                      name="i-lucide-pencil"
                      class="ds-size-icon-small"
                      aria-hidden="true"
                    />
                    {{ tx("Modifica risposta") }}
                  </p>
                  <AppIconAction
                    icon="i-lucide-x"
                    color="neutral"
                    small-icon
                    :disabled="busy"
                    @click="editingIndex = null"
                    >{{ tx("Annulla modifica") }}</AppIconAction
                  >
                </div>
                <UTextarea
                  v-model="editedAnswer"
                  :maxlength="12000"
                  :rows="4"
                  class="w-full"
                  :aria-label="tx('Modifica risposta')"
                />
                <AppFormActions>
                  <UButton
                    color="neutral"
                    variant="ghost"
                    :disabled="busy"
                    @click="editingIndex = null"
                    >{{ tx("Annulla") }}</UButton
                  >
                  <UButton
                    :disabled="busy || !editedAnswer.trim()"
                    @click="saveAnswer(index)"
                    >{{ tx("Salva modifica") }}</UButton
                  >
                </AppFormActions>
              </div>
            </div>
            <div
              v-else
              class="ds-timeline-answer flex flex-col items-end ds-gap-chat-meta"
            >
              <div
                class="flex max-w-full items-center justify-end ds-gap-related"
              >
                <AppIconAction
                  v-if="
                    item.kind !== 'note' &&
                    !publicationStarted &&
                    ['question', 'proposal'].includes(data.state)
                  "
                  icon="i-lucide-pencil"
                  small-icon
                  color="neutral"
                  :disabled="busy"
                  @click="
                    editingIndex = index;
                    editedAnswer = item.answer;
                  "
                  >{{ tx("Modifica risposta") }}</AppIconAction
                >
                <div
                  class="ds-chat-user min-w-0 ds-radius-container ds-bg-elevated ds-p-compact ds-stack-related"
                >
                  <AppMarkdown :text="item.answer" />
                  <div
                    v-if="item.attachments?.length"
                    class="ds-stack-micro ds-divider-top ds-border ds-pt-compact"
                  >
                    <div
                      v-for="att in item.attachments"
                      :key="att.id"
                      class="flex min-w-0 items-center ds-gap-related"
                    >
                      <UIcon
                        :name="
                          att.kind === 'image'
                            ? 'i-lucide-image'
                            : att.kind === 'link'
                              ? 'i-lucide-link'
                              : 'i-lucide-file-text'
                        "
                        class="ds-size-icon-small shrink-0 ds-text-muted"
                        aria-hidden="true"
                      />
                      <a
                        v-if="att.kind === 'link' && att.url"
                        :href="att.url"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="ds-link ds-type-metadata truncate"
                        >{{ att.name }}</a
                      >
                      <a
                        v-else-if="
                          (att.kind === 'image' || att.kind === 'text') &&
                          activeAttachmentIds.has(att.id)
                        "
                        :href="`/api/projects/${props.projectId}/interviews/${props.id}/attachments/${att.id}`"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="ds-link ds-type-metadata truncate"
                        >{{ att.name }}</a
                      >
                      <span
                        v-else
                        class="ds-type-metadata ds-text-muted truncate"
                        >{{ att.name }}</span
                      >
                    </div>
                  </div>
                </div>
              </div>
              <InterviewsTimelineTime
                v-if="item.answerAt"
                :value="item.answerAt"
                answer
              />
            </div>
          </div>
        </div>
        <div
          v-if="pendingQuestion"
          class="ds-timeline-entry ds-timeline-entry-end"
        >
          <InterviewsAssistantMessage
            :message="pendingQuestion"
            :time="data.output?.questionAt"
            :awaiting="!pendingQuestionAnswered"
          />
        </div>
        <div
          v-for="(message, index) in pendingMessages"
          :key="index"
          class="ds-timeline-answer flex justify-end"
        >
          <div class="flex min-w-0 flex-col items-end ds-gap-chat-meta">
            <div
              class="ds-chat-user min-w-0 ds-radius-container ds-bg-elevated ds-p-compact ds-stack-related"
            >
              <AppMarkdown :text="message.text" />
              <div
                v-if="
                  index === pendingMessages.length - 1 &&
                  pendingAttachments.length
                "
                class="ds-stack-micro ds-divider-top ds-border ds-pt-compact"
              >
                <div
                  v-for="att in pendingAttachments"
                  :key="att.id"
                  class="flex min-w-0 items-center ds-gap-related"
                >
                  <UIcon
                    :name="
                      att.kind === 'image'
                        ? 'i-lucide-image'
                        : att.kind === 'link'
                          ? 'i-lucide-link'
                          : 'i-lucide-file-text'
                    "
                    class="ds-size-icon-small shrink-0 ds-text-muted"
                    aria-hidden="true"
                  />
                  <span class="ds-type-metadata truncate">{{ att.name }}</span>
                </div>
              </div>
            </div>
            <InterviewsTimelineTime
              v-if="message.time"
              :value="message.time"
              answer
            />
          </div>
        </div>
        <div
          v-if="showingPendingTurn && streamText"
          class="ds-timeline-entry ds-timeline-entry-end"
          data-testid="interview-stream"
        >
          <InterviewsAssistantMessage :message="streamText" awaiting />
        </div>
        <p v-if="data.state === 'publishing'" role="status">
          {{
            tx(
              "Pubblicazione in corso. Non ripetere l’invio dal sistema esterno.",
            )
          }}
        </p>
        <p
          v-if="
            !subscriptionSupported &&
            (data.state === 'ready' || data.state === 'question')
          "
          role="status"
        >
          {{
            tx(
              "Questa intervista usa un collegamento precedente. Avvia una nuova intervista con il tuo account AI.",
            )
          }}
        </p>
        <template
          v-if="
            subscriptionSupported &&
            [
              'ready',
              'question',
              'proposal',
              'running',
              'publishing',
              'published',
              'uncertain',
            ].includes(data.state)
          "
        >
          <div
            v-if="data.output?.reply.kind === 'question' && !showingPendingTurn"
            class="ds-timeline-entry ds-timeline-entry-end"
          >
            <InterviewsAssistantMessage
              :message="data.output.reply.question"
              :time="data.output.questionAt"
              awaiting
            />
          </div>
          <div class="flex ds-gap-related">
            <input
              v-if="canEditAttachments"
              ref="attachmentPicker"
              type="file"
              class="sr-only"
              :accept="attachmentAccept"
              @change="onAttachmentSelected"
            />
            <div class="min-w-0 flex-1 ds-stack-field">
              <UForm
                :state="{
                  action: 'turn',
                  revision: data.revision,
                  answer,
                  acceptAvailableCopy,
                }"
                :schema="localizedSchema(interviewCommandSchema)"
                class="min-w-0 flex-1 ds-stack-field"
                @submit="turn()"
              >
                <UFormField
                  name="answer"
                  :label="tx('La tua risposta')"
                  required
                  ><UTextarea
                    v-model="displayedAnswer"
                    :maxlength="12000"
                    :rows="4"
                    class="w-full"
                    :disabled="
                      busy || data.state !== 'question' || showingPendingTurn
                    "
                    @keydown.enter.exact.prevent="
                      !busy &&
                      data.state === 'question' &&
                      !showingPendingTurn &&
                      answer.trim() &&
                      !data.output?.contextDirty &&
                      !(data.output?.pendingContext && data.draftAnswer) &&
                      turn(false)
                    "
                    @paste="onPasteAttachment"
                    @dragover="
                      if ($event.dataTransfer?.types.includes('Files'))
                        $event.preventDefault();
                    "
                    @drop="onDropAttachment"
                /></UFormField>
                <div
                  v-if="
                    (!showingPendingTurn && pendingAttachments.length) ||
                    !modelSupportsImages ||
                    hasUnsupportedImages
                  "
                  class="ds-stack-micro"
                >
                  <p
                    v-if="!modelSupportsImages"
                    class="ds-type-metadata ds-text-muted"
                  >
                    {{
                      tx(
                        "Il modello selezionato non supporta immagini: puoi allegare file testuali.",
                      )
                    }}
                  </p>
                  <p
                    v-if="hasUnsupportedImages"
                    role="status"
                    class="ds-type-metadata ds-text-warning"
                  >
                    {{
                      tx(
                        "Alcune immagini allegate verranno ignorate perché il modello scelto non supporta immagini.",
                      )
                    }}
                  </p>
                  <div
                    v-for="item in showingPendingTurn ? [] : pendingAttachments"
                    :key="item.id"
                    class="flex items-center justify-between ds-gap-related"
                  >
                    <div class="flex min-w-0 items-center ds-gap-related">
                      <UIcon
                        :name="
                          item.kind === 'image'
                            ? 'i-lucide-image'
                            : item.kind === 'link'
                              ? 'i-lucide-link'
                              : 'i-lucide-file-text'
                        "
                        class="ds-size-icon-small shrink-0 ds-text-muted"
                        aria-hidden="true"
                      />
                      <a
                        v-if="item.kind === 'link' && item.url"
                        :href="item.url"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="ds-link ds-type-metadata truncate"
                        >{{ item.name }}</a
                      >
                      <a
                        v-else-if="item.kind === 'image'"
                        :href="`/api/projects/${props.projectId}/interviews/${props.id}/attachments/${item.id}`"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="ds-link ds-type-metadata truncate"
                        >{{ item.name }}</a
                      >
                      <span v-else class="ds-type-metadata truncate">{{
                        item.name
                      }}</span>
                      <span
                        v-if="item.sizeBytes"
                        class="ds-type-metadata ds-text-muted shrink-0"
                        >{{ formatAttachmentSize(item.sizeBytes) }}</span
                      >
                    </div>
                    <AppIconAction
                      v-if="canEditAttachments"
                      icon="i-lucide-trash-2"
                      small-icon
                      color="neutral"
                      :disabled="busy"
                      @click="deleteAttachment(item.id)"
                      >{{ tx("Rimuovi allegato") }}</AppIconAction
                    >
                  </div>
                </div>
                <div
                  class="flex flex-wrap items-center justify-between ds-gap-compact"
                >
                  <AppSelectMenu
                    :model-value="chosenModel"
                    :items="modelChoices"
                    :disabled="
                      busy ||
                      publicationStarted ||
                      !['ready', 'question', 'proposal'].includes(data.state)
                    "
                    :aria-label="tx('Modello per questa intervista')"
                    quiet
                    @update:model-value="changeModel"
                  />
                  <div class="ml-auto flex items-center ds-gap-related">
                    <AppIconAction
                      icon="i-lucide-paperclip"
                      small-icon
                      color="neutral"
                      :disabled="
                        busy ||
                        data.state !== 'question' ||
                        showingPendingTurn ||
                        (data.attachments?.length ?? 0) >= 10
                      "
                      @click="attachmentPicker?.click()"
                      >{{ tx("Allega file") }}</AppIconAction
                    >
                    <UButton
                      v-if="
                        !publicationStarted &&
                        ['ready', 'question', 'running'].includes(data.state)
                      "
                      type="button"
                      color="neutral"
                      variant="outline"
                      icon="i-lucide-file-text"
                      :title="
                        tx(
                          'Chiude i chiarimenti e genera la proposta con il contesto già raccolto',
                        )
                      "
                      :disabled="
                        busy ||
                        data.state !== 'question' ||
                        showingPendingTurn ||
                        data.output?.contextDirty ||
                        (!!data.output?.pendingContext && !!data.draftAnswer)
                      "
                      @click="proposeNow"
                      >{{ tx("Genera proposta") }}</UButton
                    >
                    <UButton
                      type="submit"
                      :color="
                        data.state === 'question' && answer.trim()
                          ? 'primary'
                          : 'neutral'
                      "
                      :variant="
                        data.state === 'question' && answer.trim()
                          ? 'solid'
                          : 'soft'
                      "
                      :disabled="
                        busy ||
                        data.state !== 'question' ||
                        showingPendingTurn ||
                        !answer.trim() ||
                        data.output?.contextDirty ||
                        (!!data.output?.pendingContext && !!data.draftAnswer)
                      "
                      >{{ tx("Invia risposta") }}</UButton
                    >
                  </div>
                </div>
              </UForm>
            </div>
          </div>
        </template>
      </div>
      <InterviewsProposal
        v-if="data && (hasProposal || data.state === 'uncertain')"
        v-show="
          tab === 'proposal' && ['proposal', 'uncertain'].includes(data.state)
        "
        :interview="data"
        :consolidate-subtasks="consolidateSubtasks"
        :busy="
          busy ||
          !!data.output?.contextDirty ||
          (!!data.output?.pendingContext && !!data.draftAnswer)
        "
        @command="command"
      />
      <div
        v-if="
          data &&
          subscriptionSupported &&
          !showingPendingTurn &&
          (['question', 'proposal'].includes(data.state) ||
            (['running', 'publishing', 'published', 'uncertain'].includes(
              data.state,
            ) &&
              data.output))
        "
        v-show="tab === 'questions'"
        class="ds-timeline-indent"
      >
        <div
          class="min-w-0 flex-1 ds-stack-field ds-divider-top ds-border ds-pt-group"
        >
          <div
            v-if="data.output?.contextDirty"
            role="status"
            class="ds-bg-elevated ds-outline ds-border ds-radius-container ds-p-related flex flex-wrap items-center justify-between ds-gap-related"
          >
            <div class="min-w-0 ds-stack-micro">
              <AppStatusBadge
                status="warning"
                icon="i-lucide-triangle-alert"
                class="w-fit"
              >
                {{ tx("Contesto modificato") }}
              </AppStatusBadge>
              <p class="ds-type-body ds-text-muted">
                {{ tx("Aggiorna l’analisi prima di continuare o pubblicare.") }}
              </p>
            </div>
            <UButton
              icon="i-lucide-refresh-cw"
              :disabled="
                busy ||
                publicationStarted ||
                !['question', 'proposal'].includes(data.state)
              "
              @click="turn(true)"
              >{{ tx("Aggiorna analisi") }}</UButton
            >
          </div>
          <p
            v-else-if="data.output?.pendingContext && data.draftAnswer"
            role="status"
            class="ds-type-body ds-text-muted"
          >
            {{ tx("Invia le informazioni aggiuntive rimaste in sospeso.") }}
          </p>
          <details
            class="ds-chat-details"
            :open="
              (!!data.output?.pendingContext && !!data.draftAnswer) || undefined
            "
          >
            <summary class="cursor-pointer">
              <span class="flex items-center justify-between ds-gap-related">
                <span class="flex items-center ds-gap-related">
                  <UIcon
                    name="i-lucide-info"
                    class="ds-size-icon"
                    aria-hidden="true"
                  />
                  {{ tx("Aggiungi informazioni") }}
                </span>
                <UIcon
                  name="i-lucide-chevron-down"
                  class="ds-size-icon ds-chat-details-chevron"
                  aria-hidden="true"
                />
              </span>
            </summary>
            <div class="ds-stack-field ds-mt-field">
              <UTextarea
                v-model="displayedAdditional"
                :maxlength="12000"
                :rows="3"
                class="w-full"
                :disabled="
                  busy || !['question', 'proposal'].includes(data.state)
                "
                :aria-label="tx('Aggiungi informazioni')"
                :placeholder="
                  tx(
                    'Aggiungi dettagli che hai ricordato o informazioni utili per chiarire la richiesta.',
                  )
                "
                @paste="onPasteAttachment"
                @dragover="
                  if ($event.dataTransfer?.types.includes('Files'))
                    $event.preventDefault();
                "
                @drop="onDropAttachment"
              />
              <div
                v-if="
                  !showingPendingTurn &&
                  pendingAttachments.length &&
                  data?.state === 'proposal'
                "
                class="ds-stack-micro"
              >
                <div
                  v-for="item in pendingAttachments"
                  :key="item.id"
                  class="flex items-center justify-between ds-gap-related"
                >
                  <div class="flex min-w-0 items-center ds-gap-related">
                    <UIcon
                      :name="
                        item.kind === 'image'
                          ? 'i-lucide-image'
                          : item.kind === 'link'
                            ? 'i-lucide-link'
                            : 'i-lucide-file-text'
                      "
                      class="ds-size-icon-small shrink-0 ds-text-muted"
                      aria-hidden="true"
                    />
                    <a
                      v-if="item.kind === 'link' && item.url"
                      :href="item.url"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="ds-link ds-type-metadata truncate"
                      >{{ item.name }}</a
                    >
                    <a
                      v-else-if="item.kind === 'image'"
                      :href="`/api/projects/${props.projectId}/interviews/${props.id}/attachments/${item.id}`"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="ds-link ds-type-metadata truncate"
                      >{{ item.name }}</a
                    >
                    <span v-else class="ds-type-metadata truncate">{{
                      item.name
                    }}</span>
                    <span
                      v-if="item.sizeBytes"
                      class="ds-type-metadata ds-text-muted shrink-0"
                      >{{ formatAttachmentSize(item.sizeBytes) }}</span
                    >
                  </div>
                  <AppIconAction
                    v-if="canEditAttachments"
                    icon="i-lucide-trash-2"
                    small-icon
                    color="neutral"
                    :disabled="busy"
                    @click="deleteAttachment(item.id)"
                    >{{ tx("Rimuovi allegato") }}</AppIconAction
                  >
                </div>
              </div>
              <AppFormActions class="ml-auto items-center">
                <AppIconAction
                  icon="i-lucide-paperclip"
                  small-icon
                  color="neutral"
                  :disabled="
                    busy ||
                    publicationStarted ||
                    !['question', 'proposal'].includes(data?.state || '') ||
                    (data?.attachments?.length ?? 0) >= 10
                  "
                  @click="attachmentPicker?.click()"
                  >{{ tx("Allega file") }}</AppIconAction
                >
                <UButton
                  icon="i-lucide-send"
                  :disabled="
                    busy ||
                    publicationStarted ||
                    !['question', 'proposal'].includes(data?.state || '') ||
                    !additional.trim()
                  "
                  @click="turn(true)"
                  >{{ tx("Invia informazioni") }}</UButton
                >
              </AppFormActions>
            </div>
          </details>
          <details v-if="data.usage" class="ds-chat-details ds-stack-micro">
            <summary
              class="flex items-center ds-gap-micro cursor-pointer ds-type-metadata ds-text-muted"
            >
              <UIcon
                name="i-lucide-chevron-down"
                class="ds-size-icon-small ds-chat-details-chevron"
                aria-hidden="true"
              />
              <span>{{ tx("Consumo token") }}</span>
            </summary>
            <p class="ds-type-metadata ds-text-muted">
              {{
                tx(
                  "Consumo rilevato: {input} token in ingresso · {output} in uscita",
                  {
                    input: formatTokens(
                      data.usage.input +
                        data.usage.cacheRead +
                        data.usage.cacheWrite,
                    ),
                    output: formatTokens(data.usage.output),
                  },
                )
              }}
            </p>
            <p class="ds-type-metadata ds-text-muted">
              {{ tx("Include i turni completati con dati disponibili.") }}
            </p>
          </details>
        </div>
      </div>
      <div
        v-if="publishedProposal"
        v-show="tab === 'proposal'"
        class="ds-stack-field"
      >
        <div
          v-for="(item, ticketIndex) in [
            publishedProposal,
            ...(publishedProposal.additionalTickets ?? []),
          ]"
          :key="ticketIndex"
          :class="[
            'ds-stack-field',
            ticketIndex > 0 ? 'ds-divider-top ds-border ds-pt-section' : '',
          ]"
        >
          <p
            v-if="publishedProposal.additionalTickets?.length"
            class="ds-type-metadata ds-font-semibold ds-text-muted"
          >
            {{
              ticketIndex === 0
                ? tx("Ticket principale / Epic")
                : tx("Sotto-task {value0}", { value0: ticketIndex })
            }}
          </p>
          <h4 class="ds-font-semibold break-words">
            {{ item.title }}
          </h4>
          <p class="whitespace-pre-wrap break-words">
            {{ item.description }}
          </p>
          <ul class="list-disc ds-stack-related ds-pl-section">
            <li
              v-for="(criterion, index) in item.criteria"
              :key="index"
              class="break-words"
            >
              {{ criterion }}
            </li>
          </ul>
          <div v-if="item.openQuestions?.length" class="ds-stack-related">
            <p class="ds-type-metadata ds-font-semibold ds-text-muted">
              {{ tx("Punti aperti") }}
            </p>
            <ul class="list-disc ds-stack-related ds-pl-section">
              <li
                v-for="(question, index) in item.openQuestions"
                :key="index"
                class="break-words"
              >
                {{ question }}
              </li>
            </ul>
          </div>
        </div>
      </div>
      <div
        v-if="publishedLinks.length"
        v-show="tab === 'proposal'"
        class="flex flex-wrap ds-gap-related"
      >
        <UButton
          v-for="(published, index) in publishedLinks"
          :key="published.id"
          :to="published.url"
          target="_blank"
          rel="noopener noreferrer"
          icon="i-lucide-external-link"
          >{{
            publishedLinks.length > 1
              ? index === 0
                ? tx("Apri ticket principale")
                : tx("Apri sotto-task {value0}", { value0: index })
              : tx("Apri ticket pubblicato")
          }}</UButton
        >
      </div>
      <div
        v-if="
          subscriptionSupported &&
          data?.state === 'ready' &&
          !busy &&
          !showingPendingTurn &&
          readyAttempted
        "
        class="ds-timeline-indent ds-stack-field"
      >
        <p role="status" class="ds-type-body ds-text-muted">
          {{
            turnFailureKind === "busy"
              ? tx(
                  "Tutti gli agenti AI sono occupati. Puoi riprovare ad avviare l’intervista.",
                )
              : tx("L’avvio dell’intervista non è riuscito. Puoi riprovare.")
          }}
        </p>
        <AppFormActions align="start">
          <UButton icon="i-lucide-rotate-cw" @click="retryLastTurn">{{
            tx("Riprova")
          }}</UButton>
        </AppFormActions>
      </div>
      <p
        v-if="progressLabel"
        role="status"
        class="ds-timeline-indent flex items-center ds-gap-related ds-type-body ds-text-muted"
        data-testid="interview-progress"
      >
        <UIcon
          name="i-lucide-loader-circle"
          class="ds-size-icon motion-safe:animate-spin"
          aria-hidden="true"
        />{{ progressLabel }}
      </p>
      <InterviewsStaleSourcesModal
        :open="confirmingStaleSources"
        :sources="data?.sourceCheck ?? []"
        :busy="busy"
        @update:open="closeStaleSourcesModal"
        @confirm="confirmStaleSources"
      />
    </template>
  </div>
</template>
