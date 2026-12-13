<script setup lang="ts">
import {
  themePresets,
  themeVariables,
  decodeTheme,
  encodeTheme,
} from "#shared/appearance/themes";
import {
  densityVariables,
  type InterfaceDensity,
} from "#shared/appearance/density";
const { tx } = useAppLocale();
const preset = ref("cobalto"),
  density = ref<InterfaceDensity>("standard"),
  code = ref(encodeTheme(themePresets[0]!.colors));
const multipleSelected = ref(["one", "two"]);
const selected = ref("one"),
  dialog = ref(false),
  dialogBusy = ref(false),
  confirmDialog = ref(false),
  appearanceDialog = ref(false),
  tab = ref("first");
watch(preset, (id) => {
  const value = themePresets.find((item) => item.id === id);
  if (value) code.value = encodeTheme(value.colors);
});
const theme = computed(
  () => decodeTheme(code.value).data || themePresets[0]!.colors,
);
const variables = computed(() => ({
  ...themeVariables(theme.value),
  ...densityVariables(density.value),
  "--ds-control-height": "var(--ds-control)",
}));
const rows = computed(() => [
  { name: tx("Il mio progetto"), state: tx("Collegata") },
  { name: "Synthetic · " + "Long name ".repeat(12), state: tx("Da collegare") },
]);
const tokens = computed(() =>
  Object.entries(variables.value).map(([name, value]) => ({ name, value })),
);
const items = computed(() => [
  {
    label: tx("Progetti"),
    onSelect: () => {
      dialog.value = true;
    },
  },
  { label: tx("Clienti"), disabled: true },
]);
</script>
<template>
  <AppStack>
    <UButton
      color="neutral"
      variant="outline"
      @click="appearanceDialog = true"
      >{{ tx("Aspetto") }}</UButton
    >
    <AccountAppearanceDialog v-model:open="appearanceDialog" />
    <AppSelect
      v-model="multipleSelected"
      :filter-label="tx('Stato')"
      multiple
      :items="[
        { label: tx('Progetti'), value: 'one' },
        { label: tx('Clienti'), value: 'two' },
      ]"
      :aria-label="tx('Selezione multipla')"
    />
    <AppSelect
      v-model="density"
      quiet
      :items="[
        { label: tx('Compatta'), value: 'compact' },
        { label: tx('Standard'), value: 'standard' },
        { label: tx('Confortevole'), value: 'large' },
      ]"
      :aria-label="tx('Selettore compatto')"
    />
    <UButton color="neutral" variant="outline" @click="confirmDialog = true">{{
      tx("Conferma eliminazione")
    }}</UButton>
    <AppConfirmModal
      v-model:open="confirmDialog"
      :title="tx('Conferma eliminazione')"
      :body="tx('Esempio di conferma nel catalogo.')"
      :confirmation-text="tx('ELIMINA')"
      :confirm-label="tx('Elimina')"
      :cancel-label="tx('Annulla')"
      confirm-color="error"
      @confirm="confirmDialog = false"
    />
    <AppToolbar
      ><AppSelect
        v-model="preset"
        :items="
          themePresets.map((item) => ({ label: item.name, value: item.id }))
        "
        :aria-label="tx('Preset')" /><AppSelect
        v-model="density"
        :items="[
          { label: tx('Compatta'), value: 'compact' },
          { label: tx('Standard'), value: 'standard' },
          { label: tx('Ampia'), value: 'large' },
        ]"
        :aria-label="tx('Dimensione dell’interfaccia')" /><AppInput
        v-model="code"
        :aria-label="tx('Codice del tema')"
        class="min-w-0 flex-1"
    /></AppToolbar>
    <div
      class="ds-preview ds-stack-section"
      :style="variables"
      :data-ds-density="density"
      data-testid="design-catalog"
    >
      <h2 class="ds-type-title ds-font-semibold">{{ tx("Progetti") }}</h2>
      <div class="ds-timeline" data-testid="ds-timeline">
        <div class="ds-timeline-entry">
          <InterviewsAssistantMessage
            message="Esempio di domanda con risposta."
            time="2026-12-09T20:42:00.000Z"
          />
        </div>
        <div class="ds-timeline-entry ds-timeline-entry-end">
          <InterviewsAssistantMessage
            message="Esempio di domanda in attesa."
            awaiting
          />
        </div>
      </div>
      <AppToolbar
        ><UButton data-testid="ds-button" @click="dialog = true">{{
          tx("Nuovo")
        }}</UButton
        ><UButton variant="outline" color="neutral">{{ tx("Annulla") }}</UButton
        ><UButton disabled>{{ tx("Salva") }}</UButton
        ><UButton loading>{{ tx("Caricamento…") }}</UButton
        ><AppIconAction
          data-testid="ds-icon-action"
          icon="i-lucide-plus"
          @click="dialog = true"
          >{{ tx("Nuovo progetto") }}</AppIconAction
        ></AppToolbar
      >
      <AppToolbar
        ><AppInput
          data-testid="ds-input"
          :aria-label="tx('Nome')"
          :placeholder="tx('Nome')"
        /><AppSelect
          data-testid="ds-select"
          v-model="selected"
          :items="[
            { label: tx('Progetti'), value: 'one' },
            { label: tx('Clienti'), value: 'two' },
          ]"
          :aria-label="tx('Progetti')"
          :portal="false"
        /><UDropdownMenu :items="items" :portal="false"
          ><UButton data-testid="ds-menu-trigger" variant="outline">{{
            tx("Azioni")
          }}</UButton></UDropdownMenu
        ></AppToolbar
      >
      <UFormField :label="tx('Nome')" :error="tx('Controlla questo campo.')"
        ><AppInput
          :aria-label="tx('Controlla questo campo.')"
          aria-invalid="true"
      /></UFormField>
      <UTabs
        v-model="tab"
        :items="[
          { label: tx('Domande'), value: 'first' },
          { label: tx('Ticket proposto'), value: 'second' },
        ]"
        :content="false"
      />
      <UCard data-testid="ds-card"
        ><p>{{ tx("Il mio progetto") }}</p></UCard
      >
      <AppDataTable
        data-testid="ds-table"
        :data="rows"
        :columns="[
          { accessorKey: 'name', header: tx('Nome') },
          { accessorKey: 'state', header: tx('Stato') },
        ]"
        :search="false"
        :paginate="false"
      />
      <AppDataTable
        :data="[]"
        :columns="[{ accessorKey: 'name', header: tx('Nome') }]"
        :search="false"
        :paginate="false"
      />
      <div class="flex flex-wrap ds-gap-related">
        <AppStatusBadge icon="i-lucide-circle-check">{{
          tx("Attiva")
        }}</AppStatusBadge>
        <AppStatusBadge icon="i-lucide-circle-alert" status="warning">{{
          tx("Da configurare")
        }}</AppStatusBadge>
        <AppStatusBadge icon="i-lucide-circle-minus" status="neutral">{{
          tx("Non richiesta")
        }}</AppStatusBadge>
        <AppStatusBadge icon="i-lucide-loader-circle" status="info">{{
          tx("Analisi in corso")
        }}</AppStatusBadge>
        <AppStatusBadge icon="i-lucide-file-check" status="primary">{{
          tx("Proposta da confermare")
        }}</AppStatusBadge>
        <AppStatusBadge icon="i-lucide-circle-alert" status="error">{{
          tx("Esito da verificare")
        }}</AppStatusBadge>
      </div>
      <UAlert color="error" :title="tx('Controlla questo campo.')" /><UAlert
        color="success"
        :title="tx('Collegata')"
      />
      <AppModal
        v-model:open="dialog"
        :busy="dialogBusy"
        size="sm"
        :title="tx('Nuovo progetto')"
        :portal="false"
        ><template #body
          ><AppStack
            ><AppInput :aria-label="tx('Nome')" />
            <UCheckbox
              v-model="dialogBusy"
              :label="tx('Simula operazione in corso')"
            />
            <UButton :disabled="dialogBusy" @click="dialog = false">{{
              tx("Annulla")
            }}</UButton></AppStack
          ></template
        ></AppModal
      >
    </div>
    <AppSection :title="tx('Token del Design System')"
      ><AppDataTable
        :data="tokens"
        :columns="[
          { accessorKey: 'name', header: tx('Nome') },
          { accessorKey: 'value', header: tx('Valore') },
        ]"
    /></AppSection>
  </AppStack>
</template>
