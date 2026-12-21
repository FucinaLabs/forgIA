<script setup lang="ts">
import type {
  ImplementationDetail,
  ImplementationRepoRecord,
} from "#shared/schemas/implementations";
import {
  consumeSseStream,
  implementationErrorMessage,
} from "#shared/schemas/implementations";
import { formatActionError } from "~/utils/errors";
import {
  implementationDiffKey,
  implementationQueueLabel,
  implementationStatusMeta,
  mergeTimelinePage,
  checkpointMeta,
  checkpointSummary,
  timelineLabel,
  patchCheckLabel,
} from "~/utils/implementations";

const props = defineProps<{
  projectId: string;
  implementationId: string;
}>();
const emit = defineEmits<{ back: []; deleted: [] }>();

const { tx, formatDate } = useAppLocale();
const projectIdRef = toRef(props, "projectId");
const implIdRef = toRef(props, "implementationId");
const detailQuery = useImplementationDetail(projectIdRef, implIdRef);
const {
  command,
  busy: commandBusy,
  error: commandError,
  fetchDiff,
} = useImplementationActions(projectIdRef);

const data = computed(() => detailQuery.data.value);
const actionError = ref("");
const followupText = ref("");
const branchDraft = ref("");
const branchModalOpen = ref(false);
const pushModalOpen = ref(false);
const pushRevision = ref<number | null>(null);
const commitMessage = ref("");
const pushTokens = ref<Record<string, { username: string; token: string }>>({});
const reconcileTarget = ref<ImplementationRepoRecord | null>(null);
const reconcileOutcome = ref<"pushed" | "notPushed">("pushed");
const reconcileToken = ref({ username: "", token: "" });
// Discard transient credentials also on dismissal (Cancel, Escape or backdrop).
watch(pushModalOpen, (open) => {
  if (!open) pushTokens.value = {};
});
watch(reconcileTarget, () => {
  reconcileToken.value = { username: "", token: "" };
  reconcileOutcome.value = "pushed";
});
const deleteOpen = ref(false);
const activeDiffRepoId = ref("");
const loadedDiffKey = ref("");
const diffText = ref("");
const diffLoading = ref(false);
const diffError = ref("");
const livePhase = ref("");
let streamAbort: AbortController | null = null;
const request = useOrganizationFetch();

async function connectStream() {
  streamAbort?.abort();
  const item = data.value;
  if (!item || !["queued", "running", "pushing"].includes(item.state)) return;
  const controller = new AbortController();
  streamAbort = controller;
  try {
    const response = await request<ReadableStream<Uint8Array>>(
      `/api/projects/${props.projectId}/implementations/${props.implementationId}/stream`,
      { responseType: "stream", signal: controller.signal },
    );
    await consumeSseStream(response, controller.signal, (raw) => {
      const parsed = raw as {
        type?: string;
        role?: string;
        phase?: string;
        state?: string;
      };
      if (parsed.role) livePhase.value = parsed.role;
      else if (parsed.phase) livePhase.value = parsed.phase;
      if (
        parsed.type === "checkpoint" ||
        parsed.type === "done" ||
        parsed.type === "error" ||
        parsed.type === "state"
      ) {
        void detailQuery.invalidate();
      }
    });
  } catch {
    /* Query polling handles reconnection cleanly. */
  }
}

watch(
  () => data.value?.state,
  (state) => {
    if (state && ["queued", "running", "pushing"].includes(state)) {
      void connectStream();
    } else {
      streamAbort?.abort();
      livePhase.value = "";
    }
  },
  { immediate: true },
);

function repoDiffKey(repo: ImplementationRepoRecord): string {
  return implementationDiffKey(repo, data.value?.updatedAt);
}

function timelinePage<K extends "messages" | "checkpoints">(
  key: K,
  cursor: "beforeMessageSeq" | "beforeCheckpointSeq",
) {
  type Entry = ImplementationDetail[K][number];
  const older = shallowRef<Entry[]>([]);
  const more = ref<boolean | null>(null);
  const loading = ref(false);
  const entries = computed(() =>
    mergeTimelinePage<Entry>(older.value, data.value?.[key] ?? []),
  );
  const hasMore = computed(() => more.value ?? data.value?.[`${key}HasMore`]);
  let pending: AbortController | undefined;
  function reset() {
    pending?.abort();
    older.value = [];
    more.value = null;
    loading.value = false;
  }
  watch([projectIdRef, implIdRef], reset);
  onBeforeUnmount(reset);
  async function load() {
    const first = entries.value[0];
    if (!first || loading.value) return;
    const controller = new AbortController();
    pending = controller;
    loading.value = true;
    try {
      const res = await request<ImplementationDetail>(
        `/api/projects/${props.projectId}/implementations/${props.implementationId}`,
        {
          query: { [cursor]: first.seq, limit: 200 },
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      older.value = mergeTimelinePage<Entry>(res[key], entries.value);
      more.value = res[`${key}HasMore`];
    } catch (error) {
      if (!controller.signal.aborted)
        actionError.value = formatActionError(error);
    } finally {
      if (!controller.signal.aborted) loading.value = false;
    }
  }
  return reactive({ entries, hasMore, loading, load });
}
const messages = timelinePage("messages", "beforeMessageSeq");
const checkpoints = timelinePage("checkpoints", "beforeCheckpointSeq");
const timeline = computed(() =>
  [
    ...messages.entries.map((entry) => ({
      ...entry,
      type: "message" as const,
    })),
    ...checkpoints.entries.map((entry) => ({
      ...entry,
      type: "checkpoint" as const,
      meta: checkpointMeta(
        entry,
        data.value?.state === "running" &&
          entry.jobId === data.value.activeJob?.id &&
          entry.id === checkpoints.entries.at(-1)?.id,
        tx,
      ),
    })),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
);
watch(
  () => data.value?.revision,
  (revision) => {
    if (pushModalOpen.value && revision !== pushRevision.value) {
      pushModalOpen.value = false;
      pushTokens.value = {};
    }
  },
);

watch(
  () => props.implementationId,
  () => {
    streamAbort?.abort();
    pushModalOpen.value = false;
    pushTokens.value = {};
    reconcileToken.value = { username: "", token: "" };
    activeDiffRepoId.value = "";
    loadedDiffKey.value = "";
    diffText.value = "";
    diffError.value = "";
    livePhase.value = "";
  },
);

watch(
  () => [data.value?.repositories, data.value?.updatedAt] as const,
  ([repos]) => {
    if (!repos?.length) return;
    if (!activeDiffRepoId.value) {
      const withDiff = repos.find((r) => r.hasDiffArtifact) ?? repos[0];
      if (withDiff) void loadDiff(withDiff);
      return;
    }
    const activeRepo = repos.find(
      (r) => r.repositoryId === activeDiffRepoId.value,
    );
    if (activeRepo && repoDiffKey(activeRepo) !== loadedDiffKey.value) {
      void loadDiff(activeRepo);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  streamAbort?.abort();
  pushTokens.value = {};
  reconcileToken.value = { username: "", token: "" };
});

async function loadDiff(repo: ImplementationRepoRecord) {
  if (!repo.repositoryId) return;
  const targetId = repo.repositoryId;
  const key = repoDiffKey(repo);
  activeDiffRepoId.value = targetId;
  loadedDiffKey.value = key;
  diffText.value = "";
  diffLoading.value = true;
  diffError.value = "";
  try {
    const res = await fetchDiff(props.implementationId, targetId);
    if (activeDiffRepoId.value !== targetId || loadedDiffKey.value !== key)
      return;
    if (
      res.stats?.diffDigest !== repo.diffStats?.diffDigest ||
      res.stats?.reviewTree !== repo.diffStats?.reviewTree
    ) {
      diffError.value = tx("Il diff è cambiato. Ricarica l’implementazione.");
      return;
    }
    diffText.value = res.diff;
  } catch (error) {
    if (activeDiffRepoId.value !== targetId || loadedDiffKey.value !== key)
      return;
    diffError.value = formatActionError(error);
    diffText.value = "";
  } finally {
    if (activeDiffRepoId.value === targetId && loadedDiffKey.value === key) {
      diffLoading.value = false;
    }
  }
}

const canMutate = computed(() => Boolean(data.value?.isOwner));
const canFollowup = computed(
  () =>
    canMutate.value &&
    data.value &&
    !["queued", "running", "pushing", "pushed", "uncertain"].includes(
      data.value.state,
    ) &&
    data.value.currentPhase !== "prepare" &&
    data.value.workspaceStatus === "active",
);
const canResume = computed(
  () =>
    canMutate.value &&
    data.value &&
    ["paused", "failed", "cancelled"].includes(data.value.state) &&
    data.value.workspaceStatus === "active",
);
const canCancel = computed(
  () =>
    canMutate.value &&
    data.value &&
    ["queued", "running", "paused"].includes(data.value.state),
);
const reviewIncomplete = computed(() =>
  data.value?.repositories.some(
    (repo) =>
      repo.pushState !== "pushed" &&
      (!repo.repositoryId ||
        !repo.diffStats?.reviewTree ||
        !repo.diffStats.diffDigest ||
        repo.diffStats.truncated ||
        (repo.diffStats.filesChanged > 0 && !repo.hasDiffArtifact)),
  ),
);
const canPush = computed(
  () =>
    canMutate.value &&
    data.value &&
    data.value.state === "ready_for_review" &&
    !diffLoading.value &&
    !diffError.value &&
    !reviewIncomplete.value &&
    !data.value.pendingPush &&
    data.value.workspaceStatus === "active" &&
    data.value.repositories.some((repo) => repo.pushState !== "pushed"),
);
const canRenameBranch = computed(
  () =>
    canMutate.value &&
    data.value &&
    !["queued", "running", "pushing", "pushed", "uncertain"].includes(
      data.value.state,
    ) &&
    data.value.repositories.every((repo) => repo.pushState !== "pushed"),
);
const reposNeedingToken = computed(
  () =>
    data.value?.repositories.filter(
      (repo) =>
        repo.repositoryId &&
        repo.pushState !== "pushed" &&
        repo.visibility === "private" &&
        !repo.hasSavedCredential,
    ) ?? [],
);

function pushTokenEntry(repoId: string) {
  if (!pushTokens.value[repoId]) {
    pushTokens.value[repoId] = { username: "", token: "" };
  }
  return pushTokens.value[repoId];
}

const statusMeta = (state: ImplementationDetail["state"]) =>
  implementationStatusMeta(state, tx);

async function sendFollowup() {
  if (!data.value || !followupText.value.trim()) return;
  actionError.value = "";
  const ok = await command(data.value.id, {
    action: "followup",
    revision: data.value.revision,
    message: followupText.value.trim(),
  });
  if (ok) followupText.value = "";
  else actionError.value = commandError.value;
}

function enteredTokens() {
  return reposNeedingToken.value
    .map((repo) => {
      if (!repo.repositoryId) return null;
      const entry = pushTokens.value[repo.repositoryId];
      return entry?.username && entry?.token
        ? {
            repositoryId: repo.repositoryId,
            username: entry.username,
            token: entry.token,
          }
        : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
}

const resumeWithTokens = computed(
  () =>
    canResume.value &&
    data.value?.currentPhase === "prepare" &&
    reposNeedingToken.value.length > 0,
);
async function resumeRun() {
  if (!data.value) return;
  actionError.value = "";
  const ok = await command(data.value.id, {
    action: "resume",
    ...(resumeWithTokens.value ? { gitTokens: enteredTokens() } : {}),
    revision: data.value.revision,
  });
  if (ok) pushTokens.value = {};
  else actionError.value = commandError.value;
}

async function cancelRun() {
  if (!data.value) return;
  actionError.value = "";
  const ok = await command(data.value.id, {
    action: "cancel",
    revision: data.value.revision,
  });
  if (!ok) actionError.value = commandError.value;
}

function openRenameBranch() {
  if (!data.value) return;
  branchDraft.value = data.value.branchName;
  branchModalOpen.value = true;
}

async function submitBranchRename() {
  if (!data.value || !branchDraft.value.trim()) return;
  actionError.value = "";
  const ok = await command(data.value.id, {
    action: "updateBranch",
    revision: data.value.revision,
    branchName: branchDraft.value.trim(),
  });
  if (ok) branchModalOpen.value = false;
  else actionError.value = commandError.value;
}

function openPush() {
  if (!canPush.value || !data.value) return;
  pushRevision.value = data.value.revision;
  pushModalOpen.value = true;
}

async function confirmPush() {
  if (
    !data.value ||
    !canPush.value ||
    pushRevision.value !== data.value.revision
  )
    return;
  actionError.value = "";
  const gitTokens = enteredTokens();
  const ok = await command(data.value.id, {
    action: "push",
    revision: pushRevision.value,
    confirmed: true,
    ...(commitMessage.value.trim()
      ? { commitMessage: commitMessage.value.trim() }
      : {}),
    ...(gitTokens.length ? { gitTokens } : {}),
  });
  if (ok) {
    pushTokens.value = {};
    pushModalOpen.value = false;
  } else {
    actionError.value = commandError.value;
  }
}

async function submitReconcile() {
  if (!data.value || !reconcileTarget.value?.repositoryId) return;
  actionError.value = "";
  const ok = await command(data.value.id, {
    action: "reconcile",
    revision: data.value.revision,
    repositoryId: reconcileTarget.value.repositoryId,
    outcome: reconcileOutcome.value,
    ...(reconcileOutcome.value === "pushed" &&
    reconcileToken.value.username &&
    reconcileToken.value.token
      ? {
          gitToken: {
            repositoryId: reconcileTarget.value.repositoryId,
            username: reconcileToken.value.username,
            token: reconcileToken.value.token,
          },
        }
      : {}),
  });
  if (ok) {
    reconcileToken.value = { username: "", token: "" };
    reconcileTarget.value = null;
  } else {
    actionError.value = commandError.value;
  }
}

async function confirmDelete() {
  if (!data.value) return;
  actionError.value = "";
  const ok = await command(data.value.id, {
    action: "delete",
    revision: data.value.revision,
  });
  if (ok) {
    deleteOpen.value = false;
    emit("deleted");
  } else {
    actionError.value = commandError.value;
  }
}

function downloadPatchUrl(repo: ImplementationRepoRecord) {
  return `/api/projects/${props.projectId}/implementations/${props.implementationId}/diff?repositoryId=${encodeURIComponent(repo.repositoryId || repo.id)}&download=1`;
}
</script>

<template>
  <div class="flex flex-col ds-gap-section min-w-0">
    <div class="flex flex-wrap items-center justify-between ds-gap-compact">
      <UButton
        variant="ghost"
        color="neutral"
        icon="i-lucide-arrow-left"
        @click="emit('back')"
      >
        {{ tx("Torna alle implementazioni") }}
      </UButton>
      <div v-if="data" class="flex flex-wrap items-center ds-gap-compact">
        <AppStatusBadge
          :status="statusMeta(data.state).status"
          :icon="statusMeta(data.state).icon"
        >
          {{ statusMeta(data.state).label }}
          <template v-if="data.currentPhase === 'prepare'">
            · {{ tx("Preparazione") }}
          </template>
          <template v-else-if="livePhase && livePhase !== 'prepare'">
            · {{ timelineLabel(livePhase, tx) }}</template
          >
        </AppStatusBadge>
        <span
          v-if="data.currentPhase === 'prepare' && data.state === 'running'"
          role="status"
          class="ds-type-metadata"
        >
          {{
            tx("Repository clonati {count} di {total}", {
              count: data.preparedRepositories,
              total: data.repositories.length,
            })
          }}
        </span>
        <AppStatusBadge
          v-if="data.currentPhase !== 'prepare'"
          status="neutral"
          icon="i-lucide-repeat"
        >
          {{ tx("Cicli") }} {{ data.cycleCount }}/{{ data.maxReviewCycles }}
        </AppStatusBadge>
        <UButton
          v-if="canCancel"
          size="sm"
          color="neutral"
          variant="outline"
          icon="i-lucide-square"
          :loading="commandBusy"
          @click="cancelRun"
        >
          {{ tx("Annulla") }}
        </UButton>
        <UButton
          v-if="canResume && !resumeWithTokens"
          size="sm"
          icon="i-lucide-play"
          :loading="commandBusy"
          @click="resumeRun"
        >
          {{ tx("Riprendi") }}
        </UButton>
        <UButton
          v-if="canPush"
          size="sm"
          color="primary"
          icon="i-lucide-upload"
          @click="openPush"
        >
          {{ tx("Approva e push") }}
        </UButton>
        <UButton
          v-if="
            canMutate && data.state !== 'running' && data.state !== 'pushing'
          "
          size="sm"
          color="error"
          variant="ghost"
          icon="i-lucide-trash-2"
          @click="deleteOpen = true"
        >
          {{ tx("Elimina") }}
        </UButton>
      </div>
    </div>

    <UAlert
      v-if="actionError"
      color="error"
      variant="soft"
      :title="actionError"
    />
    <p
      v-if="detailQuery.isPending.value"
      role="status"
      class="ds-type-body ds-text-muted"
    >
      {{ tx("Caricamento implementazione…") }}
    </p>
    <UAlert
      v-else-if="detailQuery.error.value"
      color="error"
      variant="soft"
      :title="formatActionError(detailQuery.error.value)"
    />

    <template v-else-if="data">
      <UAlert
        v-if="data.lastErrorCode"
        color="warning"
        variant="soft"
        :title="tx(implementationErrorMessage(data.lastErrorCode))"
      />
      <UAlert
        v-if="
          data.state === 'ready_for_review' &&
          reviewIncomplete &&
          data.lastErrorCode !== 'review-invalid'
        "
        color="warning"
        variant="soft"
        :title="
          tx(
            'Pubblicazione bloccata. Verifica file binari, esclusioni e dimensione del diff, poi invia un follow-up.',
          )
        "
      />

      <form
        v-if="resumeWithTokens"
        class="ds-stack-group"
        @submit.prevent="resumeRun"
      >
        <div
          v-for="repo in reposNeedingToken"
          :key="`resume-tok-${repo.id}`"
          class="ds-stack-related"
        >
          <p class="ds-type-metadata ds-text-muted">
            {{
              tx(
                "Credenziali temporanee solo in memoria per il clone del repository privato:",
              )
            }}
            {{ repo.repositoryName }}
          </p>
          <div class="grid grid-cols-1 md:grid-cols-2 ds-gap-compact">
            <AppInput
              required
              v-model="pushTokenEntry(repo.repositoryId!).username"
              :placeholder="tx('Utente Git')"
            />
            <AppInput
              required
              v-model="pushTokenEntry(repo.repositoryId!).token"
              type="password"
              :placeholder="tx('Token temporaneo')"
            />
          </div>
        </div>
        <AppFormActions>
          <UButton type="submit" icon="i-lucide-play" :loading="commandBusy">{{
            tx("Riprendi")
          }}</UButton>
        </AppFormActions>
      </form>
      <AppSection
        :title="`#${data.externalTicketId} · ${data.ticketSnapshot.title}`"
        :description="`${tx('Branch condiviso')}: ${data.branchName}`"
      >
        <div class="flex flex-wrap items-center ds-gap-compact ds-mb-field">
          <UButton
            v-if="canRenameBranch"
            size="sm"
            color="neutral"
            variant="outline"
            icon="i-lucide-pencil"
            @click="openRenameBranch"
          >
            {{ tx("Rinomina branch") }}
          </UButton>
          <span class="ds-type-metadata ds-text-muted">
            {{ tx("Modello") }}: {{ data.defaultProvider }} /
            {{ data.defaultModel }}
          </span>
          <span
            v-if="data.activeJob?.queuePosition"
            class="ds-type-metadata ds-text-muted"
          >
            {{ implementationQueueLabel(data.activeJob.queuePosition, tx) }}.
            {{
              tx(
                "La posizione segue priorità e data di inserimento. Carico, quote e rinvii possono cambiare l’ordine di avvio.",
              )
            }}
          </span>
          <span v-if="data.usage" class="ds-type-metadata ds-text-muted">
            {{ tx("Token") }}: {{ data.usage.input + data.usage.cacheRead }} in
            / {{ data.usage.output }} out
          </span>
        </div>

        <div class="flex flex-wrap ds-gap-compact">
          <div
            v-for="repo in data.repositories"
            :key="repo.id"
            class="ds-card flex flex-wrap items-center ds-gap-compact"
          >
            <UButton
              size="sm"
              :variant="
                activeDiffRepoId === repo.repositoryId ? 'solid' : 'outline'
              "
              color="neutral"
              icon="i-lucide-git-branch"
              @click="loadDiff(repo)"
            >
              {{ repo.repositoryName }}
            </UButton>
            <AppStatusBadge
              :status="
                repo.pushState === 'pushed'
                  ? 'success'
                  : repo.pushState === 'uncertain' ||
                      repo.pushState === 'failed'
                    ? 'error'
                    : 'neutral'
              "
              :icon="
                repo.pushState === 'pushed'
                  ? 'i-lucide-check'
                  : repo.pushState === 'uncertain'
                    ? 'i-lucide-alert-triangle'
                    : 'i-lucide-clock'
              "
            >
              {{ repo.pushState }}
            </AppStatusBadge>
            <AppStatusBadge
              v-if="repo.diffStats?.patchCheck"
              :status="
                repo.diffStats.patchCheck.status === 'passed'
                  ? 'success'
                  : repo.diffStats.patchCheck.status === 'skipped'
                    ? 'neutral'
                    : 'warning'
              "
              icon="i-lucide-git-commit-horizontal"
            >
              {{ patchCheckLabel(repo.diffStats.patchCheck.status, tx) }}
            </AppStatusBadge>
            <span v-if="repo.diffStats" class="ds-type-metadata ds-text-muted">
              {{ repo.diffStats.filesChanged }} file (+{{
                repo.diffStats.insertions
              }}
              -{{ repo.diffStats.deletions }})
            </span>
            <UButton
              v-if="repo.hasDiffArtifact"
              size="xs"
              variant="ghost"
              icon="i-lucide-download"
              :to="downloadPatchUrl(repo)"
              external
            >
              {{ tx("Patch") }}
            </UButton>
            <UButton
              v-if="canMutate && repo.pushState === 'uncertain'"
              size="xs"
              color="error"
              variant="outline"
              @click="reconcileTarget = repo"
            >
              {{ tx("Riconcilia") }}
            </UButton>
          </div>
        </div>
      </AppSection>

      <AppSection :title="tx('Diff modifiche')">
        <p v-if="diffLoading" role="status" class="ds-type-body ds-text-muted">
          {{ tx("Caricamento diff…") }}
        </p>
        <UAlert
          v-else-if="diffError"
          color="error"
          variant="soft"
          :title="diffError"
        />
        <p v-else-if="!diffText" class="ds-type-body ds-text-muted">
          {{ tx("Nessuna modifica registrata per il repository selezionato.") }}
        </p>
        <pre
          v-else
          class="ds-type-metadata overflow-x-auto whitespace-pre-wrap break-words"
          >{{ diffText }}</pre>
      </AppSection>

      <AppSection v-if="data.latestReview" :title="tx('Ultima revisione')">
        <div class="ds-stack-related">
          <AppStatusBadge
            :status="
              data.latestReview.verdict === 'approved' ? 'success' : 'warning'
            "
            :icon="
              data.latestReview.verdict === 'approved'
                ? 'i-lucide-check-circle-2'
                : 'i-lucide-alert-circle'
            "
          >
            {{
              data.latestReview.verdict === "approved"
                ? tx("Approvata")
                : tx("Correzioni richieste")
            }}
          </AppStatusBadge>
          <AppMarkdown :text="data.latestReview.summary" />
          <ul
            v-if="data.latestReview.findings.length"
            class="flex flex-col ds-gap-compact"
          >
            <li
              v-for="(finding, index) in data.latestReview.findings"
              :key="index"
              class="ds-type-body"
            >
              <AppStatusBadge
                :status="
                  finding.severity === 'critical' ||
                  finding.severity === 'major'
                    ? 'error'
                    : 'neutral'
                "
                icon="i-lucide-flag"
              >
                {{ finding.severity }}
              </AppStatusBadge>
              {{
                finding.path
                  ? ` ${finding.path}${finding.line ? `:${finding.line}` : ""} — `
                  : " "
              }}
              {{ finding.message }}
            </li>
          </ul>
        </div>
      </AppSection>

      <AppSection :title="tx('Timeline agenti e checkpoint')">
        <div class="flex flex-col ds-gap-compact">
          <div
            v-if="messages.hasMore || checkpoints.hasMore"
            class="flex flex-wrap ds-gap-compact"
          >
            <UButton
              v-if="messages.hasMore"
              variant="outline"
              color="neutral"
              size="sm"
              :loading="messages.loading"
              @click="messages.load"
              >{{ tx("Carica messaggi precedenti") }}</UButton
            >
            <UButton
              v-if="checkpoints.hasMore"
              variant="outline"
              color="neutral"
              size="sm"
              :loading="checkpoints.loading"
              @click="checkpoints.load"
              >{{ tx("Carica checkpoint precedenti") }}</UButton
            >
          </div>
          <article
            v-for="entry in timeline"
            :key="entry.id"
            class="ds-card ds-stack-related"
          >
            <div class="flex flex-wrap items-center ds-gap-compact">
              <AppStatusBadge
                v-if="entry.type === 'message'"
                status="neutral"
                icon="i-lucide-bot"
                >{{ timelineLabel(entry.role, tx) }} ·
                {{ timelineLabel(entry.kind, tx) }}</AppStatusBadge
              >
              <AppStatusBadge
                v-else
                :status="entry.meta.status"
                :icon="entry.meta.icon"
                >{{ timelineLabel(entry.phase, tx) }} ·
                {{ entry.meta.label }}</AppStatusBadge
              >
              <span class="ds-type-metadata ds-text-muted"
                >{{ tx("Ciclo") }} {{ entry.cycle }}</span
              >
              <time
                class="ds-type-metadata ds-text-muted"
                :datetime="entry.createdAt"
                >{{ formatDate(entry.createdAt) }}</time
              >
            </div>
            <AppMarkdown
              v-if="entry.type === 'message'"
              :text="entry.content"
            />
            <p v-else-if="entry.status !== 'started'" class="ds-type-body">
              {{ checkpointSummary(entry, tx) }}
            </p>
          </article>
        </div>
      </AppSection>

      <AppSection v-if="canFollowup" :title="tx('Invia follow-up')">
        <form class="ds-stack-group" @submit.prevent="sendFollowup">
          <UTextarea
            v-model="followupText"
            :rows="3"
            :placeholder="
              tx(
                'Richiedi correzioni, chiarimenti o nuovi test sul workspace corrente prima del push…',
              )
            "
          />
          <AppFormActions>
            <UButton
              type="submit"
              :disabled="!followupText.trim()"
              :loading="commandBusy"
            >
              {{ tx("Invia al supervisore") }}
            </UButton>
          </AppFormActions>
        </form>
      </AppSection>
    </template>

    <AppModal
      v-model:open="branchModalOpen"
      size="sm"
      :title="tx('Rinomina branch condiviso')"
      :busy="commandBusy"
    >
      <template #body>
        <form class="ds-stack-group" @submit.prevent="submitBranchRename">
          <UFormField :label="tx('Nuovo nome branch')" required>
            <AppInput v-model="branchDraft" />
          </UFormField>
          <AppFormActions>
            <UButton type="submit" :loading="commandBusy">
              {{ tx("Salva") }}
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              @click="branchModalOpen = false"
            >
              {{ tx("Annulla") }}
            </UButton>
          </AppFormActions>
        </form>
      </template>
    </AppModal>

    <AppModal
      v-model:open="pushModalOpen"
      :title="tx('Conferma pubblicazione su nuovo branch')"
      :busy="commandBusy"
    >
      <template #body>
        <form v-if="data" class="ds-stack-group" @submit.prevent="confirmPush">
          <p class="ds-type-body ds-text-muted">
            {{
              tx(
                "Verrà creato un nuovo branch senza force-push né cancellazioni su ciascun repository ancora non pubblicato:",
              )
            }}
            <strong>{{ data.branchName }}</strong>
          </p>
          <UFormField :label="tx('Messaggio di commit')">
            <AppInput
              v-model="commitMessage"
              :placeholder="`ForgIA: ${data.ticketSnapshot.title}`"
            />
          </UFormField>
          <div
            v-for="repo in reposNeedingToken"
            :key="`push-tok-${repo.id}`"
            class="ds-stack-related"
          >
            <p class="ds-type-metadata ds-text-muted">
              {{ tx("Token temporaneo solo in memoria per il push su:") }}
              {{ repo.repositoryName }}
            </p>
            <div class="grid grid-cols-1 md:grid-cols-2 ds-gap-compact">
              <AppInput
                v-model="pushTokenEntry(repo.repositoryId!).username"
                :placeholder="tx('Utente Git')"
              />
              <AppInput
                v-model="pushTokenEntry(repo.repositoryId!).token"
                type="password"
                :placeholder="tx('Token temporaneo')"
              />
            </div>
          </div>
          <AppFormActions>
            <UButton type="submit" color="primary" :loading="commandBusy">
              {{ tx("Conferma e push") }}
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              @click="pushModalOpen = false"
            >
              {{ tx("Annulla") }}
            </UButton>
          </AppFormActions>
        </form>
      </template>
    </AppModal>

    <AppModal
      :open="!!reconcileTarget"
      size="sm"
      :title="tx('Riconcilia push incerto')"
      :busy="commandBusy"
      @update:open="!$event && (reconcileTarget = null)"
    >
      <template #body>
        <form
          v-if="reconcileTarget"
          class="ds-stack-group"
          @submit.prevent="submitReconcile"
        >
          <p class="ds-type-body ds-text-muted">
            {{
              tx(
                "Verifica sul repository remoto se il branch è stato creato prima di proseguire. ForgIA non ripete automaticamente il push.",
              )
            }}
          </p>
          <UFormField :label="tx('Esito verificato')">
            <AppSelectMenu
              v-model="reconcileOutcome"
              :items="[
                {
                  label: tx('Il branch è già presente sul remoto'),
                  value: 'pushed',
                },
                {
                  label: tx('Il branch NON è stato creato sul remoto'),
                  value: 'notPushed',
                },
              ]"
              value-key="value"
            />
          </UFormField>
          <div
            v-if="
              reconcileOutcome === 'pushed' &&
              reconcileTarget.visibility === 'private' &&
              !reconcileTarget.hasSavedCredential
            "
            class="grid grid-cols-1 md:grid-cols-2 ds-gap-compact"
          >
            <AppInput
              v-model="reconcileToken.username"
              :placeholder="tx('Utente Git')"
            />
            <AppInput
              v-model="reconcileToken.token"
              type="password"
              :placeholder="tx('Token temporaneo')"
            />
          </div>
          <AppFormActions>
            <UButton type="submit" :loading="commandBusy">
              {{ tx("Conferma riconciliazione") }}
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              @click="reconcileTarget = null"
            >
              {{ tx("Annulla") }}
            </UButton>
          </AppFormActions>
        </form>
      </template>
    </AppModal>

    <AppConfirmModal
      :open="deleteOpen"
      :title="tx('Elimina implementazione')"
      :description="
        tx(
          'Elimina solo il record interno di ForgIA, il workspace locale e i relativi artefatti. Nessun branch o ticket esterno sarà modificato o eliminato.',
        )
      "
      :confirmation-text="tx('ELIMINA')"
      :confirm-label="tx('Elimina')"
      confirm-color="error"
      :cancel-label="tx('Annulla')"
      :busy="commandBusy"
      @update:open="deleteOpen = $event"
      @confirm="confirmDelete"
    />
  </div>
</template>
