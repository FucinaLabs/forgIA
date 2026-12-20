<script setup lang="ts">
import type { AiConnection, AiSelection } from "#shared/schemas/ai";
import { aiModelChoices } from "#shared/schemas/ai";
import type { ImplementationDetail } from "#shared/schemas/implementations";
import type { RepositoryRecord } from "#shared/schemas/repositories";
import { formatActionError } from "~/utils/errors";

const props = defineProps<{ open: boolean; projectId: string }>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  created: [item: ImplementationDetail];
}>();

const { tx } = useAppLocale();
const request = useOrganizationFetch();
const projectIdRef = toRef(props, "projectId");
const {
  create,
  busy: creating,
  error: actionError,
} = useImplementationActions(projectIdRef);

const connections = ref<
  { id: string; provider: string; externalProject: string; label?: string }[]
>([]);
const repositories = ref<RepositoryRecord[]>([]);
const aiConnections = ref<AiConnection[]>([]);
const loading = ref(false);

const selectedConnectionId = ref("");
const ticketId = ref("");
const selectedRepoIds = ref<string[]>([]);
const branchName = ref("");
const instructions = ref("");
const useProjectKnowledge = ref(true);
const useOrganizationKnowledge = ref(true);
const defaultAiKey = ref("");
const showRoleOverrides = ref(false);
const showRetentionOverrides = ref(false);
const timeoutMinutes = ref("");
const workspaceRetentionDays = ref("");
const artifactRetentionPushedDays = ref("");
const artifactRetentionUnpushedDays = ref("");
const roleSelections = ref<Record<string, string>>({
  supervisor: "__default__",
  planner: "__default__",
  coder: "__default__",
  reviewer: "__default__",
});
const transientTokens = ref<
  Record<string, { username: string; token: string }>
>({});
const formError = ref("");

async function loadOptions() {
  loading.value = true;
  formError.value = "";
  try {
    const [ticketingRes, reposRes, aiRes] = await Promise.all([
      request<{
        items: {
          id: string;
          provider: string;
          externalProject: string;
          systemName?: string;
        }[];
      }>(`/api/projects/${props.projectId}/ticketing`),
      request<{ items: RepositoryRecord[] }>(
        `/api/projects/${props.projectId}/repositories`,
      ),
      request<{ items: AiConnection[] }>("/api/ai"),
    ]);
    connections.value = ticketingRes.items.map((item) => ({
      id: item.id,
      provider: item.provider,
      externalProject: item.externalProject,
      label: item.systemName
        ? `${item.systemName} · ${item.externalProject}`
        : `${item.provider} · ${item.externalProject}`,
    }));
    repositories.value = reposRes.items;
    aiConnections.value = aiRes.items;
    if (!selectedConnectionId.value && connections.value[0]) {
      selectedConnectionId.value = connections.value[0].id;
    }
    if (!selectedRepoIds.value.length && repositories.value[0]) {
      selectedRepoIds.value = [repositories.value[0].id];
    }
    const def =
      aiConnections.value.find((item) => item.isDefault) ??
      aiConnections.value[0];
    defaultAiKey.value = def
      ? (aiItems.value.find(
          ({ ai }) =>
            ai.instanceId === def.instanceId && ai.model === def.model,
        )?.value ?? "")
      : "";
  } catch (error) {
    formError.value = formatActionError(error);
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      void loadOptions();
    } else {
      // Clear ephemeral tokens immediately when modal closes (VIN-003).
      transientTokens.value = {};
      formError.value = "";
    }
  },
);

const connectionItems = computed(() =>
  connections.value.map((item) => ({
    label: item.label || item.externalProject,
    value: item.id,
  })),
);

const aiItems = computed(() => aiModelChoices(aiConnections.value));

const roleAiItems = computed(() => [
  { label: tx("Usa modello predefinito"), value: "__default__" },
  ...aiItems.value,
]);

function toggleRepo(id: string) {
  if (selectedRepoIds.value.includes(id)) {
    selectedRepoIds.value = selectedRepoIds.value.filter((item) => item !== id);
  } else {
    selectedRepoIds.value = [...selectedRepoIds.value, id];
  }
}

const reposNeedingToken = computed(() =>
  repositories.value.filter(
    (repo) =>
      selectedRepoIds.value.includes(repo.id) &&
      repo.visibility === "private" &&
      !repo.hasCredential,
  ),
);

function tokenEntry(repoId: string) {
  if (!transientTokens.value[repoId]) {
    transientTokens.value[repoId] = { username: "", token: "" };
  }
  return transientTokens.value[repoId];
}

function parseOptionalBound(raw: string, min: number, max: number) {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < min || num > max) return "invalid";
  return num;
}

let pendingRequest: { signature: string; id: string } | undefined;
async function submit() {
  formError.value = "";
  if (!selectedConnectionId.value) {
    formError.value = tx("Seleziona un collegamento ticketing.");
    return;
  }
  if (!ticketId.value.trim()) {
    formError.value = tx("Inserisci l’identificativo del ticket esistente.");
    return;
  }
  if (!selectedRepoIds.value.length) {
    formError.value = tx("Seleziona almeno un repository.");
    return;
  }
  const selectedAi = aiItems.value.find(
    (item) => item.value === defaultAiKey.value,
  )?.ai;
  if (!selectedAi) {
    formError.value = tx("Scegli un modello disponibile.");
    return;
  }
  const roleModels: Record<string, AiSelection> = {};
  for (const [role, key] of Object.entries(roleSelections.value)) {
    if (!key || key === "__default__") continue;
    const choice = aiItems.value.find((item) => item.value === key);
    if (!choice) {
      formError.value = tx("Il collegamento AI è cambiato. Aggiorna i dati.");
      return;
    }
    roleModels[role] = choice.ai;
  }
  const gitTokens = reposNeedingToken.value
    .map((repo) => {
      const entry = transientTokens.value[repo.id];
      return entry?.username && entry?.token
        ? {
            repositoryId: repo.id,
            username: entry.username,
            token: entry.token,
          }
        : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const parsedTimeout = parseOptionalBound(timeoutMinutes.value, 1, 480);
  const parsedWs = parseOptionalBound(workspaceRetentionDays.value, 0, 3650);
  const parsedPushed = parseOptionalBound(
    artifactRetentionPushedDays.value,
    0,
    3650,
  );
  const parsedUnpushed = parseOptionalBound(
    artifactRetentionUnpushedDays.value,
    0,
    3650,
  );
  if (
    parsedTimeout === "invalid" ||
    parsedWs === "invalid" ||
    parsedPushed === "invalid" ||
    parsedUnpushed === "invalid"
  ) {
    formError.value = tx(
      "Controlla i valori inseriti: devono rispettare gli intervalli ammessi.",
    );
    return;
  }

  const payload = {
    connectionId: selectedConnectionId.value,
    ticketId: ticketId.value.trim(),
    repositoryIds: selectedRepoIds.value,
    ...(branchName.value.trim() ? { branchName: branchName.value.trim() } : {}),
    instructions: instructions.value.trim(),
    useProjectKnowledge: useProjectKnowledge.value,
    useOrganizationKnowledge: useOrganizationKnowledge.value,
    ...(parsedTimeout !== undefined
      ? { timeoutMs: parsedTimeout * 60000 }
      : {}),
    ...(parsedWs !== undefined ? { workspaceRetentionDays: parsedWs } : {}),
    ...(parsedPushed !== undefined
      ? { artifactRetentionPushedDays: parsedPushed }
      : {}),
    ...(parsedUnpushed !== undefined
      ? { artifactRetentionUnpushedDays: parsedUnpushed }
      : {}),
    ai: selectedAi,
    ...(Object.keys(roleModels).length ? { roleModels } : {}),
  };
  const signature = JSON.stringify(payload);
  if (pendingRequest?.signature !== signature)
    pendingRequest = { signature, id: crypto.randomUUID() };
  const created = await create({
    ...payload,
    requestId: pendingRequest.id,
    ...(gitTokens.length ? { gitTokens } : {}),
  });
  if (created) {
    pendingRequest = undefined;
    transientTokens.value = {};
    ticketId.value = "";
    branchName.value = "";
    instructions.value = "";
    timeoutMinutes.value = "";
    workspaceRetentionDays.value = "";
    artifactRetentionPushedDays.value = "";
    artifactRetentionUnpushedDays.value = "";
    emit("created", created);
    emit("update:open", false);
  } else {
    formError.value = actionError.value;
  }
}
</script>

<template>
  <AppModal
    :open="open"
    size="lg"
    :title="tx('Nuova implementazione')"
    :busy="creating"
    @update:open="emit('update:open', $event)"
  >
    <template #body>
      <p v-if="loading" role="status" class="ds-type-body ds-text-muted">
        {{ tx("Caricamento risorse del progetto…") }}
      </p>
      <form v-else class="ds-stack-group" @submit.prevent="submit">
        <UFormField :label="tx('Sistema ticketing')" required>
          <AppSelectMenu
            v-model="selectedConnectionId"
            :items="connectionItems"
            value-key="value"
            :placeholder="tx('Seleziona un collegamento ticketing')"
          />
        </UFormField>
        <UFormField
          :label="tx('ID ticket esistente')"
          :help="
            tx(
              'Inserisci l’ID numerico del ticket o una chiave Jira come FIX-1.',
            )
          "
          required
        >
          <AppInput
            v-model="ticketId"
            :placeholder="tx('Inserisci ID ticket')"
          />
        </UFormField>
        <UFormField :label="tx('Repository target')" required>
          <div class="flex flex-col ds-gap-compact">
            <label
              v-for="repo in repositories"
              :key="repo.id"
              class="ds-choice-row"
            >
              <UCheckbox
                :model-value="selectedRepoIds.includes(repo.id)"
                @update:model-value="toggleRepo(repo.id)"
              />
              <span class="ds-type-body">
                {{ repo.name }}
                <span class="ds-type-metadata ds-text-muted">
                  ({{ repo.referenceBranch || tx("nessun branch") }})
                </span>
              </span>
            </label>
          </div>
        </UFormField>
        <div
          v-for="repo in reposNeedingToken"
          :key="`tok-${repo.id}`"
          class="ds-stack-related"
        >
          <p class="ds-type-metadata ds-text-muted">
            {{
              tx(
                "Credenziali temporanee solo in memoria per il clone del repository privato:",
              )
            }}
            {{ repo.name }}
          </p>
          <div class="grid grid-cols-1 md:grid-cols-2 ds-gap-compact">
            <AppInput
              v-model="tokenEntry(repo.id).username"
              :placeholder="tx('Utente Git')"
            />
            <AppInput
              v-model="tokenEntry(repo.id).token"
              type="password"
              :placeholder="tx('Token temporaneo')"
            />
          </div>
        </div>
        <UFormField
          :label="tx('Nome branch condiviso (opzionale)')"
          :help="
            tx(
              'Lo stesso branch sarà creato su tutti i repository selezionati solo dopo la tua approvazione al push.',
            )
          "
        >
          <AppInput v-model="branchName" placeholder="forgia/ticket-123-..." />
        </UFormField>
        <UFormField :label="tx('Istruzioni aggiuntive (opzionale)')">
          <UTextarea
            v-model="instructions"
            :rows="3"
            :placeholder="
              tx('Vincoli, priorità o contesto specifico per il supervisore…')
            "
          />
        </UFormField>
        <UFormField :label="tx('Modello AI predefinito')">
          <AppSelectMenu
            v-model="defaultAiKey"
            :items="aiItems"
            value-key="value"
            :placeholder="tx('Seleziona account e modello')"
          />
        </UFormField>
        <div class="flex flex-wrap ds-gap-compact">
          <UCheckbox
            v-model="useProjectKnowledge"
            :label="tx('Includi knowledge di progetto')"
          />
          <UCheckbox
            v-model="useOrganizationKnowledge"
            :label="tx('Includi knowledge organizzazione')"
          />
        </div>
        <div>
          <UButton
            type="button"
            variant="ghost"
            size="sm"
            :icon="
              showRoleOverrides
                ? 'i-lucide-chevron-up'
                : 'i-lucide-chevron-down'
            "
            @click="showRoleOverrides = !showRoleOverrides"
          >
            {{ tx("Override modelli per ruolo (opzionale)") }}
          </UButton>
          <div
            v-if="showRoleOverrides"
            class="grid grid-cols-1 md:grid-cols-2 ds-gap-compact ds-mt-compact"
          >
            <UFormField
              v-for="role in ['supervisor', 'planner', 'coder', 'reviewer']"
              :key="role"
              :label="role"
            >
              <AppSelectMenu
                v-model="roleSelections[role]"
                :items="roleAiItems"
                value-key="value"
              />
            </UFormField>
          </div>
        </div>
        <div>
          <UButton
            type="button"
            variant="ghost"
            size="sm"
            :icon="
              showRetentionOverrides
                ? 'i-lucide-chevron-up'
                : 'i-lucide-chevron-down'
            "
            @click="showRetentionOverrides = !showRetentionOverrides"
          >
            {{ tx("Timeout e retention per questo job (opzionale)") }}
          </UButton>
          <div
            v-if="showRetentionOverrides"
            class="grid grid-cols-1 md:grid-cols-2 ds-gap-compact ds-mt-compact"
          >
            <UFormField :label="tx('Timeout massimo job (minuti)')">
              <AppInput
                v-model="timeoutMinutes"
                type="number"
                min="1"
                max="480"
                placeholder="1–480"
              />
            </UFormField>
            <UFormField
              :label="tx('Retention workspace dopo pubblicazione (giorni)')"
            >
              <AppInput
                v-model="workspaceRetentionDays"
                type="number"
                min="0"
                max="3650"
                placeholder="0–3650"
              />
            </UFormField>
            <UFormField :label="tx('Retention diff e log dopo push (giorni)')">
              <AppInput
                v-model="artifactRetentionPushedDays"
                type="number"
                min="0"
                max="3650"
                placeholder="0–3650"
              />
            </UFormField>
            <UFormField
              :label="
                tx(
                  'Retention artefatti dopo annullamento o fallimento (giorni)',
                )
              "
            >
              <AppInput
                v-model="artifactRetentionUnpushedDays"
                type="number"
                min="0"
                max="3650"
                placeholder="0–3650"
              />
            </UFormField>
          </div>
        </div>
        <UAlert
          v-if="formError"
          color="error"
          variant="soft"
          :title="formError"
        />
        <AppFormActions>
          <UButton
            type="submit"
            :loading="creating"
            :disabled="!connections.length || !repositories.length"
          >
            {{ tx("Avvia implementazione") }}
          </UButton>
          <UButton
            color="neutral"
            variant="outline"
            :disabled="creating"
            @click="emit('update:open', false)"
          >
            {{ tx("Annulla") }}
          </UButton>
        </AppFormActions>
      </form>
    </template>
  </AppModal>
</template>
