<script setup lang="ts">
const props = defineProps<{ open: boolean; projectId: string }>();
const emit = defineEmits<{ "update:open": [value: boolean] }>();
const { tx } = useAppLocale();
const projectIdRef = toRef(props, "projectId");
const settingsQuery = useImplementationSettings(projectIdRef);
const {
  saveSettings,
  busy: saving,
  error: actionError,
} = useImplementationActions(projectIdRef);

const timeoutMinutes = ref("");
const maxReviewCycles = ref("");
const workspaceRetentionDays = ref("");
const artifactRetentionPushedDays = ref("");
const artifactRetentionUnpushedDays = ref("");
const formError = ref("");

watch(
  () => [props.open, settingsQuery.data.value] as const,
  ([isOpen, data]) => {
    if (!isOpen || !data) return;
    formError.value = "";
    timeoutMinutes.value =
      data.overrides.timeoutMs !== null
        ? String(Math.round(data.overrides.timeoutMs / 60000))
        : "";
    maxReviewCycles.value =
      data.overrides.maxReviewCycles !== null
        ? String(data.overrides.maxReviewCycles)
        : "";
    workspaceRetentionDays.value =
      data.overrides.workspaceRetentionDays !== null
        ? String(data.overrides.workspaceRetentionDays)
        : "";
    artifactRetentionPushedDays.value =
      data.overrides.artifactRetentionPushedDays !== null
        ? String(data.overrides.artifactRetentionPushedDays)
        : "";
    artifactRetentionUnpushedDays.value =
      data.overrides.artifactRetentionUnpushedDays !== null
        ? String(data.overrides.artifactRetentionUnpushedDays)
        : "";
  },
  { immediate: true },
);

function parseOptionalInt(
  raw: string,
  min: number,
  max: number,
): number | null | "invalid" {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < min || num > max) return "invalid";
  return num;
}

async function submit() {
  formError.value = "";
  const minutes = parseOptionalInt(timeoutMinutes.value, 1, 480);
  const cycles = parseOptionalInt(maxReviewCycles.value, 1, 20);
  const wsDays = parseOptionalInt(workspaceRetentionDays.value, 0, 3650);
  const pushedDays = parseOptionalInt(
    artifactRetentionPushedDays.value,
    0,
    3650,
  );
  const unpushedDays = parseOptionalInt(
    artifactRetentionUnpushedDays.value,
    0,
    3650,
  );
  if (
    minutes === "invalid" ||
    cycles === "invalid" ||
    wsDays === "invalid" ||
    pushedDays === "invalid" ||
    unpushedDays === "invalid"
  ) {
    formError.value = tx(
      "Controlla i valori inseriti: devono rispettare gli intervalli ammessi.",
    );
    return;
  }
  const saved = await saveSettings({
    revision: settingsQuery.data.value?.revision ?? 0,
    timeoutMs: minutes === null ? null : minutes * 60000,
    maxReviewCycles: cycles,
    workspaceRetentionDays: wsDays,
    artifactRetentionPushedDays: pushedDays,
    artifactRetentionUnpushedDays: unpushedDays,
  });
  if (saved) emit("update:open", false);
  else formError.value = actionError.value;
}
</script>

<template>
  <AppModal
    :open="open"
    :title="tx('Impostazioni implementazioni')"
    :busy="saving"
    variant="settings"
    @update:open="emit('update:open', $event)"
  >
    <template #body>
      <p
        v-if="settingsQuery.isPending.value"
        role="status"
        class="ds-type-body ds-text-muted"
      >
        {{ tx("Caricamento impostazioni…") }}
      </p>
      <form
        v-else-if="settingsQuery.data.value"
        class="ds-stack-group"
        @submit.prevent="submit"
      >
        <p class="ds-type-body ds-text-muted">
          {{
            tx(
              "Lascia un campo vuoto per usare il valore predefinito dell’installazione.",
            )
          }}
        </p>
        <UFormField
          :label="tx('Timeout massimo job (minuti)')"
          :help="`${tx('Predefinito')}: ${Math.round(settingsQuery.data.value.defaults.timeoutMs / 60000)} min (1–480)`"
        >
          <AppInput
            v-model="timeoutMinutes"
            type="number"
            min="1"
            max="480"
            :placeholder="
              String(
                Math.round(settingsQuery.data.value.defaults.timeoutMs / 60000),
              )
            "
          />
        </UFormField>
        <UFormField
          :label="tx('Cicli massimi di revisione')"
          :help="`${tx('Predefinito')}: ${settingsQuery.data.value.defaults.maxReviewCycles} (1–20)`"
        >
          <AppInput
            v-model="maxReviewCycles"
            type="number"
            min="1"
            max="20"
            :placeholder="
              String(settingsQuery.data.value.defaults.maxReviewCycles)
            "
          />
        </UFormField>
        <UFormField
          :label="tx('Retention workspace dopo pubblicazione (giorni)')"
          :help="`${tx('Predefinito')}: ${settingsQuery.data.value.defaults.workspaceRetentionDays === 0 ? tx('alla pubblicazione') : `${settingsQuery.data.value.defaults.workspaceRetentionDays} gg`} (0 = ${tx('alla pubblicazione')}, 1–3650)`"
        >
          <AppInput
            v-model="workspaceRetentionDays"
            type="number"
            min="0"
            max="3650"
            :placeholder="
              String(settingsQuery.data.value.defaults.workspaceRetentionDays)
            "
          />
        </UFormField>
        <UFormField
          :label="tx('Retention diff e log dopo push (giorni)')"
          :help="`${tx('Predefinito')}: ${settingsQuery.data.value.defaults.artifactRetentionPushedDays === 0 ? tx('illimitata') : `${settingsQuery.data.value.defaults.artifactRetentionPushedDays} gg`} (0 = ${tx('illimitata')}, 1–3650)`"
        >
          <AppInput
            v-model="artifactRetentionPushedDays"
            type="number"
            min="0"
            max="3650"
            :placeholder="
              String(
                settingsQuery.data.value.defaults.artifactRetentionPushedDays,
              )
            "
          />
        </UFormField>
        <UFormField
          :label="
            tx('Retention artefatti dopo annullamento o fallimento (giorni)')
          "
          :help="`${tx('Predefinito')}: ${settingsQuery.data.value.defaults.artifactRetentionUnpushedDays === 0 ? tx('illimitata') : `${settingsQuery.data.value.defaults.artifactRetentionUnpushedDays} gg`} (0 = ${tx('illimitata')}, 1–3650). ${tx('Workspace e checkpoint restano conservati fino a pubblicazione o cancellazione esplicita.')}`"
        >
          <AppInput
            v-model="artifactRetentionUnpushedDays"
            type="number"
            min="0"
            max="3650"
            :placeholder="
              String(
                settingsQuery.data.value.defaults.artifactRetentionUnpushedDays,
              )
            "
          />
        </UFormField>
        <UAlert
          v-if="formError"
          color="error"
          variant="soft"
          :title="formError"
        />
        <AppFormActions>
          <UButton type="submit" :loading="saving">
            {{ tx("Salva impostazioni") }}
          </UButton>
          <UButton
            color="neutral"
            variant="outline"
            :disabled="saving"
            @click="emit('update:open', false)"
          >
            {{ tx("Annulla") }}
          </UButton>
        </AppFormActions>
      </form>
    </template>
  </AppModal>
</template>
