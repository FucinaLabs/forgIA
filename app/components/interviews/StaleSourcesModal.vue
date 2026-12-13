<script setup lang="ts">
import type { SavedInterview } from "#shared/schemas/saved-interviews";
const props = defineProps<{
  open: boolean;
  sources: NonNullable<SavedInterview["sourceCheck"]>;
  busy?: boolean;
  error?: string;
}>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  confirm: [];
}>();
const { tx } = useAppLocale();
const staleSources = computed(() =>
  props.sources.filter((item) => item.freshness !== "current"),
);
</script>
<template>
  <AppConfirmModal
    :open="open"
    title="Copie dei repository non aggiornate"
    body="Puoi aggiornare le copie nella sezione Repository senza perdere l’intervista, oppure proseguire con le copie locali già disponibili (non verrà eseguito alcun pull)."
    :confirmation-text="tx('PROSEGUI')"
    confirm-label="Prosegui con le copie disponibili"
    cancel-label="Annulla"
    confirm-color="primary"
    confirmation-tone="warning"
    :busy="busy"
    :error="error"
    @update:open="emit('update:open', $event)"
    @confirm="emit('confirm')"
  >
    <ul
      v-if="staleSources.length"
      class="list-disc ds-stack-micro ds-pl-section ds-type-metadata ds-text-muted"
    >
      <li v-for="source in staleSources" :key="source.id">
        {{ source.name }} ·
        {{
          source.freshness === "stale"
            ? tx("Aggiornamento disponibile")
            : tx("Aggiornamento non verificabile")
        }}
      </li>
    </ul>
  </AppConfirmModal>
</template>
