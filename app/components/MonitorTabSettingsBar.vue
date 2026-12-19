<script setup lang="ts">
const props = defineProps<{
  title: string;
  icon: string;
  enabled: boolean;
  retentionDays: number | null;
  canEdit: boolean;
  saving?: boolean;
  open?: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  save: [patch: { enabled: boolean; retentionDays: number | null }];
}>();

const { tx } = useAppLocale();
const draftEnabled = ref(props.enabled);
const draftDays = ref(
  props.retentionDays === null ? "-1" : String(props.retentionDays),
);

function syncDraft() {
  draftEnabled.value = props.enabled;
  draftDays.value =
    props.retentionDays === null ? "-1" : String(props.retentionDays);
}

watch(() => [props.enabled, props.retentionDays, props.open], syncDraft);

function resolveDays(): number | null {
  const parsed = Number.parseInt(String(draftDays.value ?? "").trim(), 10);
  if (parsed === -1) return null;
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 3650) {
    return parsed;
  }
  return props.retentionDays === null ? null : (props.retentionDays ?? 30);
}

function submitModal() {
  emit("save", {
    enabled: draftEnabled.value,
    retentionDays: resolveDays(),
  });
  emit("update:open", false);
}

function activateFromEmpty() {
  emit("save", {
    enabled: true,
    retentionDays: resolveDays(),
  });
}
</script>

<template>
  <div v-if="!enabled" class="ds-monitor-empty">
    <div class="ds-monitor-empty-icon">
      <UIcon :name="icon" class="ds-size-icon-large" aria-hidden="true" />
    </div>

    <div class="ds-monitor-empty-title-row">
      <h3 class="ds-monitor-empty-title">{{ title }}</h3>
    </div>

    <p class="ds-monitor-empty-description">
      {{
        canEdit
          ? tx(
              "Questa sezione è attualmente disattivata. Imposta la conservazione (-1 = illimitata) e attivala per iniziare a raccogliere i dati.",
            )
          : tx(
              "Questa sezione è attualmente disattivata da un amministratore di ForgIA.",
            )
      }}
    </p>

    <template v-if="canEdit">
      <div class="ds-monitor-empty-form">
        <label class="ds-type-metadata ds-text-muted">
          {{ tx("Conservazione") }}
        </label>
        <div class="ds-monitor-empty-input-wrap">
          <AppInput
            v-model="draftDays"
            type="number"
            :min="-1"
            :max="3650"
            :disabled="saving"
            :aria-label="tx('Giorni di conservazione')"
            class="w-full"
          />
          <span class="ds-monitor-empty-input-suffix" aria-hidden="true">
            {{ tx("giorni") }}
          </span>
        </div>
      </div>

      <UButton
        color="primary"
        :loading="saving"
        class="ds-monitor-empty-submit"
        :label="tx('Attiva {name}', { name: title })"
        @click="activateFromEmpty"
      />
    </template>
  </div>

  <AppModal
    v-if="canEdit"
    :open="open"
    size="sm"
    :title="tx('Configura {name}', { name: title })"
    :description="
      tx('Gestisci la raccolta e la conservazione dei dati del Monitor.')
    "
    @update:open="emit('update:open', $event)"
  >
    <template #body>
      <div class="ds-monitor-settings">
        <section class="ds-monitor-settings-card">
          <div class="ds-monitor-settings-row">
            <div class="ds-monitor-settings-row-copy">
              <span class="ds-monitor-settings-label">{{
                tx("Raccolta dati")
              }}</span>
              <span class="ds-type-metadata ds-text-muted">
                {{
                  draftEnabled
                    ? tx("La sezione registra nuovi eventi.")
                    : tx("La sezione non registra nuovi eventi.")
                }}
              </span>
            </div>
            <USwitch
              v-model="draftEnabled"
              :disabled="saving"
              :aria-label="tx('Attiva la raccolta dati')"
            />
          </div>
        </section>

        <section class="ds-monitor-settings-card">
          <div class="ds-monitor-settings-section-heading">
            <div>
              <h4 class="ds-monitor-settings-label">
                {{ tx("Conservazione") }}
              </h4>
              <p class="ds-type-metadata ds-text-muted">
                {{
                  tx(
                    "Scegli per quanti giorni conservare i dati raccolti. Usa -1 per una conservazione illimitata.",
                  )
                }}
              </p>
            </div>
          </div>
          <div class="ds-monitor-settings-input-row">
            <AppInput
              v-model="draftDays"
              type="number"
              :min="-1"
              :max="3650"
              :disabled="saving"
              :aria-label="tx('Giorni di conservazione')"
            />
            <span class="ds-monitor-settings-input-unit" aria-hidden="true">
              {{ tx("giorni") }}
            </span>
          </div>
        </section>
      </div>
    </template>
    <template #footer>
      <div class="flex items-center justify-end ds-gap-related w-full">
        <UButton
          color="neutral"
          variant="outline"
          :label="tx('Annulla')"
          @click="emit('update:open', false)"
        />
        <UButton
          color="primary"
          :loading="saving"
          :label="tx('Salva')"
          @click="submitModal"
        />
      </div>
    </template>
  </AppModal>
</template>
