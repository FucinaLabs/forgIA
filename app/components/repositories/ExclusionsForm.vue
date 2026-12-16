<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import {
  aiExclusionEditorSchema,
  parseAiExclusionText,
  type AiExclusionsView,
} from "#shared/schemas/ai-exclusions";
import { formatActionError } from "~/utils/errors";
const props = withDefaults(
  defineProps<{
    endpoint: string;
    editable?: boolean;
    organization?: boolean;
  }>(),
  { editable: true, organization: false },
);
const emit = defineEmits<{ busy: [value: boolean] }>();
const { tx, localizedSchema } = useAppLocale();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const { $queryClient } = useNuxtApp();
const action = useAction();
watch(action.busy, (value) => emit("busy", value));
const queryKey = computed(() => ["ai-exclusions", scope, props.endpoint]);
const query = useQuery(
  computed(() => ({
    queryKey: queryKey.value,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      request<AiExclusionsView>(props.endpoint, { signal, retry: 0 }),
  })),
);
const baseline = ref<AiExclusionsView>();
const state = reactive({ text: "" });
const dirty = computed(
  () => !!baseline.value && state.text !== baseline.value.rules.join("\n"),
);
watch(
  query.data,
  (value) => {
    if (value && !dirty.value) {
      baseline.value = value;
      state.text = value.rules.join("\n");
    }
  },
  { immediate: true },
);
const labels = computed(() => ({
  "built-in": tx("Protezioni comuni di ForgIA"),
  installation: tx("Regole dell’installazione (ENV)"),
  organization: tx("Regole dell’organizzazione"),
  "repository-file": tx("Regole dal file .forgiaignore"),
}));
const notice = useAppNotification();
async function save() {
  if (!baseline.value || !props.editable) return;
  await action.run(async () => {
    const updated = await request<AiExclusionsView>(props.endpoint, {
      method: "PUT",
      body: {
        revision: baseline.value!.revision,
        rules: parseAiExclusionText(state.text),
      },
      retry: 0,
    });
    baseline.value = updated;
    state.text = updated.rules.join("\n");
    $queryClient.setQueryData(queryKey.value, updated);
    notice.show({
      color: "success",
      title: tx("Esclusioni AI salvate. Si applicano alle nuove interviste."),
    });
  });
}
</script>

<template>
  <div class="ds-stack-section" :aria-busy="query.isFetching.value">
    <p class="ds-type-body ds-text-muted">
      {{
        tx(
          "Le regole si sommano: un repository può aggiungere esclusioni, senza annullare quelle comuni o dell’organizzazione. Le interviste già avviate conservano le regole precedenti e il contesto già acquisito.",
        )
      }}
    </p>
    <p class="ds-type-body ds-text-muted">
      {{
        tx(
          "Le esclusioni proteggono la consultazione dei file del repository. Testi, ticket, allegati e knowledge aggiunti alla conversazione possono essere inviati al provider AI scelto, insieme ai risultati consentiti dei tool e alla cronologia.",
        )
      }}
    </p>
    <AppNotice
      v-if="query.error.value"
      :trigger="query.error.value"
      color="error"
      :title="formatActionError(query.error.value)"
      :actions="[
        { label: tx('Riprova caricamento'), onClick: () => query.refetch() },
      ]"
    />
    <p
      v-if="query.isPending.value"
      role="status"
      class="ds-type-body ds-text-muted"
    >
      {{ tx("Caricamento delle esclusioni AI…") }}
    </p>
    <template v-if="baseline">
      <UForm
        :schema="localizedSchema(aiExclusionEditorSchema)"
        :state="state"
        class="ds-width-form ds-stack-field"
        @submit="save"
      >
        <UFormField
          name="text"
          :label="
            organization
              ? tx('Esclusioni dell’organizzazione')
              : tx('Esclusioni aggiuntive del repository')
          "
          :description="
            tx(
              'Una regola per riga. Esempi: secrets/ esclude una cartella a ogni livello; /private/ parte dalla radice; *.p12 esclude un tipo di file; src/**/private?.ts usa * e ?. Sono ammessi commenti con #, ma nessuna negazione con !.',
            )
          "
        >
          <UTextarea
            v-model="state.text"
            :rows="7"
            :maxlength="8192"
            :disabled="action.busy.value || !editable"
            class="w-full"
            :aria-label="
              organization
                ? tx('Esclusioni dell’organizzazione')
                : tx('Esclusioni aggiuntive del repository')
            "
          />
        </UFormField>
        <AppNotice color="error" :description="action.error.value" />
        <AppFormActions v-if="editable">
          <UButton
            type="submit"
            :loading="action.busy.value"
            :disabled="!dirty"
            >{{ tx("Salva esclusioni AI") }}</UButton
          >
        </AppFormActions>
      </UForm>
      <AppSection
        v-for="group in baseline.inherited"
        :key="group.source"
        :title="labels[group.source]"
      >
        <p
          v-if="group.source === 'installation'"
          class="ds-type-metadata ds-text-muted"
        >
          {{
            tx(
              "L’operatore configura queste regole con FORGIA_AI_EXCLUDE_PATHS. Qui sono consultabili in sola lettura.",
            )
          }}
        </p>
        <p
          v-if="group.source === 'organization'"
          class="ds-type-metadata ds-text-muted"
        >
          {{
            tx(
              "Gli amministratori le modificano in Organizzazione → Esclusioni AI.",
            )
          }}
        </p>
        <p
          v-if="group.source === 'repository-file'"
          class="ds-type-metadata ds-text-muted"
        >
          {{
            tx(
              "Puoi aggiungere un file .forgiaignore nella radice del repository con la stessa sintassi. Le modifiche diventano disponibili dopo la sincronizzazione e valgono per le nuove interviste.",
            )
          }}
        </p>
        <ul v-if="group.rules.length" class="ds-stack-micro">
          <li
            v-for="rule in group.rules"
            :key="rule"
            class="ds-type-metadata ds-font-mono break-all"
          >
            {{ rule }}
          </li>
        </ul>
        <p v-else class="ds-type-metadata ds-text-muted">
          {{ tx("Nessuna regola aggiuntiva.") }}
        </p>
      </AppSection>
    </template>
  </div>
</template>
