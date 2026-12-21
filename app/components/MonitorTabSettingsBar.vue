<script setup lang="ts">
const props = defineProps<{
  section: "technical" | "metrics" | "logs";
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

const retention = computed(() => {
  const days = Number(draftDays.value);
  if (days === -1) return null;
  return Number.isInteger(days) && days >= 1 && days <= 3650 ? days : undefined;
});

function submitModal() {
  if (retention.value === undefined) return;
  emit("save", {
    enabled: draftEnabled.value,
    retentionDays: retention.value,
  });
  emit("update:open", false);
}

function activateFromEmpty() {
  emit("save", {
    enabled: true,
    retentionDays: props.retentionDays,
  });
}
</script>

<template>
  <div v-if="!enabled" class="ds-monitor-empty">
    <div class="ds-monitor-empty-icon">
      <UIcon :name="icon" class="ds-size-icon-large" aria-hidden="true" />
    </div>

    <h3 class="ds-monitor-empty-title">{{ title }}</h3>

    <p class="ds-monitor-empty-description">
      {{
        canEdit
          ? tx(
              "Questa sezione è disattivata. Puoi riattivarla mantenendo la conservazione impostata.",
            )
          : tx(
              "Questa sezione è attualmente disattivata da un amministratore di ForgIA.",
            )
      }}
    </p>

    <template v-if="canEdit">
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
      tx('Gestisci la sezione e la conservazione dei dati del Monitor.')
    "
    @update:open="emit('update:open', $event)"
  >
    <template #body>
      <div class="ds-monitor-settings">
        <section class="ds-monitor-settings-card">
          <div class="ds-monitor-settings-row">
            <div class="ds-monitor-settings-row-copy">
              <span class="ds-monitor-settings-label">{{
                section === "metrics"
                  ? tx("Raccolta dati")
                  : tx("Visibilità della sezione")
              }}</span>
              <span class="ds-type-metadata ds-text-muted">
                {{
                  section === "logs"
                    ? tx(
                        "La registrazione degli eventi di audit rimane attiva.",
                      )
                    : section === "technical"
                      ? tx(
                          "La registrazione dei log tecnici dipende dalla configurazione del server.",
                        )
                      : draftEnabled
                        ? tx("La sezione registra nuovi eventi.")
                        : tx("La sezione non registra nuovi eventi.")
                }}
              </span>
            </div>
            <USwitch
              v-model="draftEnabled"
              :disabled="saving"
              :aria-label="
                section === 'metrics'
                  ? tx('Attiva la raccolta dati')
                  : tx('Visibilità della sezione')
              "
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
          :disabled="retention === undefined"
          @click="submitModal"
        />
      </div>
    </template>
  </AppModal>
</template>
