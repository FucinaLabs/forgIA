<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { findMatchingAiExclusion } from "#shared/ai-exclusions";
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
const testPath = ref("");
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
const groupLabels = computed(() => ({
  "built-in": tx("ForgIA"),
  installation: tx("Installazione"),
  organization: tx("Organizzazione"),
  "repository-file": ".forgiaignore",
}));
const sourceDescriptions = computed(() => ({
  "built-in": tx("Protezioni predefinite di ForgIA, sempre attive."),
  installation: tx(
    "Regole definite dall’operatore per tutta questa installazione.",
  ),
  organization: tx("Regole comuni a tutti i repository dell’organizzazione."),
  "repository-file": tx("Regole lette dal file nella radice del repository."),
}));
const pathCheckResult = computed(() => {
  const candidate = testPath.value.trim().replace(/^\/+/, "");
  if (!candidate || !baseline.value) return null;
  const isDir = candidate.endsWith("/");
  const editorRules = parseAiExclusionText(state.text);
  const editorHit = findMatchingAiExclusion(editorRules, candidate, isDir);
  if (editorHit) return { excluded: true };
  return {
    excluded: baseline.value.inherited.some((group) =>
      findMatchingAiExclusion(group.rules, candidate, isDir),
    ),
  };
});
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
    <div v-if="baseline" class="ds-exclusions-layout">
      <div class="ds-exclusions-main">
        <AppSection
          variant="framed"
          :title="
            organization
              ? tx('Regole dell’organizzazione')
              : tx('Esclusioni aggiuntive del repository')
          "
          icon="i-lucide-shield-ban"
        >
          <UForm
            :schema="localizedSchema(aiExclusionEditorSchema)"
            :state="state"
            class="ds-stack-field"
            @submit="save"
          >
            <p v-if="organization" class="ds-type-metadata ds-text-muted">
              {{
                `${sourceDescriptions.organization} ${tx("Le interviste già avviate conservano le regole precedenti.")}`
              }}
            </p>
            <UFormField name="text">
              <UTextarea
                v-model="state.text"
                :rows="4"
                :maxlength="8192"
                :disabled="action.busy.value || !editable"
                class="w-full resize-y ds-font-mono"
                :placeholder="'secrets/\n/private/\n*.p12'"
                :aria-label="
                  organization
                    ? tx('Regole dell’organizzazione')
                    : tx('Esclusioni aggiuntive del repository')
                "
              />
            </UFormField>
            <AppNotice color="error" :description="action.error.value" />
            <div
              v-if="editable"
              class="flex flex-wrap justify-end ds-gap-compact"
            >
              <UButton
                type="submit"
                :loading="action.busy.value"
                :disabled="!dirty"
              >
                {{ tx("Salva modifiche") }}
              </UButton>
            </div>
          </UForm>
        </AppSection>

        <AppSection
          variant="framed"
          :title="tx('Verifica un percorso')"
          icon="i-lucide-search"
        >
          <div class="ds-stack-field">
            <p class="ds-type-metadata ds-text-muted">
              {{ tx("Verifica basata sulle regole salvate.") }}
            </p>
            <AppInput
              v-model="testPath"
              :class="[
                'w-full ds-font-mono',
                pathCheckResult
                  ? pathCheckResult.excluded
                    ? 'ds-exclusions-check-warning'
                    : 'ds-exclusions-check-success'
                  : undefined,
              ]"
              :color="
                pathCheckResult
                  ? pathCheckResult.excluded
                    ? 'warning'
                    : 'success'
                  : undefined
              "
              :highlight="!!pathCheckResult"
              :placeholder="'backend/secrets/prod.json'"
              :aria-label="tx('Verifica un percorso')"
              :aria-invalid="pathCheckResult?.excluded || undefined"
            />
          </div>
        </AppSection>
      </div>

      <AppSection
        variant="framed"
        :title="tx('Protezioni attive')"
        icon="i-lucide-shield-check"
      >
        <div class="ds-stack-field">
          <p class="ds-type-body ds-text-muted">
            {{
              tx("Le regole di ForgIA e dell’installazione valgono per tutti.")
            }}
          </p>
          <div
            v-for="(group, index) in baseline.inherited"
            :key="group.source"
            class="ds-stack-related"
            :class="{
              'ds-divider-top ds-border ds-pt-compact': index > 0,
            }"
          >
            <div class="min-w-0 ds-stack-micro">
              <div class="flex flex-wrap items-center ds-gap-compact">
                <h3 class="ds-type-component">
                  {{ groupLabels[group.source] }}
                </h3>
                <UBadge
                  v-if="group.rules.length"
                  color="neutral"
                  variant="soft"
                >
                  {{ group.rules.length }}
                  {{ tx(group.rules.length === 1 ? "regola" : "regole") }}
                </UBadge>
              </div>
              <p class="ds-type-metadata ds-text-muted">
                {{ sourceDescriptions[group.source] }}
              </p>
            </div>
            <ul v-if="group.rules.length" class="flex flex-wrap ds-gap-micro">
              <li
                v-for="rule in group.rules"
                :key="rule"
                class="w-fit max-w-full ds-type-metadata ds-font-mono ds-bg-elevated ds-radius-control ds-px-compact ds-py-related break-all"
              >
                {{ rule }}
              </li>
            </ul>
            <p v-else class="ds-type-metadata ds-text-muted">
              {{ tx("Nessuna regola configurata a questo livello.") }}
            </p>
          </div>
        </div>
      </AppSection>
    </div>
  </div>
</template>
