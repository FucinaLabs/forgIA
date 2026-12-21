<script setup lang="ts">
import {
  type SavedInterview,
  type InterviewCommand,
} from "#shared/schemas/saved-interviews";
import { interviewProposalSchema } from "#shared/schemas/interviews";
interface DraftTicket {
  title: string;
  description: string;
  criteria: string;
  openQuestions: string;
}
const props = defineProps<{
  interview: SavedInterview;
  busy: boolean;
  consolidateSubtasks: boolean;
}>();
const emit = defineEmits<{ command: [input: InterviewCommand] }>();
const { tx, localizedSchema, formatDate } = useAppLocale();
const drafts = ref<DraftTicket[]>([
  { title: "", description: "", criteria: "", openQuestions: "" },
]);
const confirming = ref(false);
const proposal = computed(() =>
  props.interview.output?.reply.kind === "proposal"
    ? props.interview.output.reply
    : null,
);
const publishedTickets = computed(
  () => props.interview.output?.publishedTickets ?? [],
);
function parseDraft(draft: DraftTicket) {
  const openQuestions = draft.openQuestions
    .split("\n")
    .map((item) => item.trim())
    .filter(Boolean);
  return {
    title: draft.title,
    description: draft.description,
    criteria: draft.criteria
      .split("\n")
      .map((item) => item.trim())
      .filter(Boolean),
    ...(openQuestions.length ? { openQuestions } : {}),
  };
}
const parsed = computed(() => {
  const [first, ...rest] = drafts.value;
  const primary = parseDraft(
    first ?? { title: "", description: "", criteria: "", openQuestions: "" },
  );
  return {
    ...primary,
    ...(rest.length ? { additionalTickets: rest.map(parseDraft) } : {}),
  };
});
const parsedTickets = computed(() => [
  parsed.value,
  ...(parsed.value.additionalTickets ?? []),
]);
const hasOpenQuestions = computed(() =>
  parsedTickets.value.some((ticket) => !!ticket.openQuestions?.length),
);
const baseline = ref("");
const incoming = ref<NonNullable<typeof proposal.value> | null>(null);
function toDraft(item: {
  title: string;
  description: string;
  criteria: string[];
  openQuestions?: string[];
}): DraftTicket {
  return {
    title: item.title,
    description: item.description,
    criteria: item.criteria.join("\n"),
    openQuestions: (item.openQuestions ?? []).join("\n"),
  };
}
function applyProposal(value: NonNullable<typeof proposal.value>) {
  drafts.value = [
    toDraft(value),
    ...(value.additionalTickets ?? []).map(toDraft),
  ];
  baseline.value = JSON.stringify(parsed.value);
  incoming.value = null;
}
function removeTicket(index: number) {
  if (index <= 0 || publishedTickets.value[index]) return;
  drafts.value.splice(index, 1);
}
watch(
  () => JSON.stringify(proposal.value),
  () => {
    const value = proposal.value;
    if (!value) return;
    if (baseline.value && JSON.stringify(parsed.value) !== baseline.value)
      incoming.value = value;
    else applyProposal(value);
  },
  { immediate: true },
);
const schema = interviewProposalSchema;
const uncertain = computed(() => props.interview.state === "uncertain");
const recoveryChoice = ref("");
const recoveredTicketId = ref("");
const needsRecovery = computed(
  () =>
    uncertain.value &&
    (props.interview.output?.pendingPublication !== undefined ||
      props.interview.output?.publicationVersion !== 1),
);
const recoveryReady = computed(
  () =>
    !needsRecovery.value ||
    recoveryChoice.value === "absent" ||
    (recoveryChoice.value === "found" &&
      /^\d{1,15}$/.test(recoveredTicketId.value)),
);
watch(
  () => props.interview.revision,
  () => {
    recoveryChoice.value = "";
    recoveredTicketId.value = "";
  },
);
function retryPublication() {
  if (!recoveryReady.value) return;
  confirming.value = false;
  emit("command", {
    action: "publish",
    revision: props.interview.revision,
    confirmed: true,
    retry: true,
    ...(needsRecovery.value
      ? {
          reconciliation:
            recoveryChoice.value === "found"
              ? { ticketId: recoveredTicketId.value }
              : { notPublished: true as const },
        }
      : {}),
  });
}
const retryLabel = computed(() =>
  tx(
    props.interview.mode === "new"
      ? "Riprova pubblicazione"
      : "Riprova aggiornamento",
  ),
);
const submitLabel = computed(() => {
  if (uncertain.value) return retryLabel.value;
  if (props.consolidateSubtasks || drafts.value.length === 1)
    return props.interview.mode === "new"
      ? tx("Crea ticket")
      : tx("Aggiorna ticket");
  const count = drafts.value.length - 1;
  if (props.interview.mode === "new")
    return count === 1
      ? tx("Crea epic e 1 sotto-task")
      : tx("Crea epic e {value0} sotto-task", { value0: count });
  return count === 1
    ? tx("Aggiorna e crea 1 sotto-task")
    : tx("Aggiorna e crea {value0} sotto-task", { value0: count });
});
const publishConfirmBody = computed(() => {
  if (props.consolidateSubtasks && drafts.value.length > 1)
    return tx(
      "Verrà creato un solo ticket con i sotto-task nella descrizione, assegnato al tuo account del ticketing.",
    );
  if (drafts.value.length === 1)
    return tx(
      "Verrà creato un ticket nel progetto esterno scelto, assegnato al tuo account del ticketing.",
    );
  if (publishedTickets.value.length) {
    const remaining = drafts.value.length - publishedTickets.value.length;
    return remaining === 1
      ? tx(
          "Verrà creato 1 sotto-task rimanente nel progetto esterno scelto, assegnato al tuo account del ticketing.",
        )
      : tx(
          "Verranno creati {value0} sotto-task rimanenti nel progetto esterno scelto, assegnati al tuo account del ticketing.",
          { value0: remaining },
        );
  }
  const subtasks = drafts.value.length - 1;
  return subtasks === 1
    ? tx(
        "Verranno creati il ticket principale e 1 sotto-task nel progetto esterno scelto, assegnati al tuo account del ticketing.",
      )
    : tx(
        "Verranno creati il ticket principale e {value0} sotto-task nel progetto esterno scelto, assegnati al tuo account del ticketing.",
        { value0: subtasks },
      );
});
</script>
<template>
  <div class="flex min-w-0 flex-col ds-gap-section">
    <div v-if="incoming" class="ds-stack-related">
      <p role="status" class="ds-type-body ds-text-muted">
        {{
          tx(
            "È disponibile una nuova proposta. La tua bozza è stata conservata.",
          )
        }}
      </p>
      <UButton
        color="neutral"
        variant="outline"
        @click="applyProposal(incoming)"
        >{{ tx("Usa la nuova proposta") }}</UButton
      >
    </div>
    <details v-if="interview.originalTicket">
      <summary class="cursor-pointer">
        {{ tx("Contenuto originale del ticket") }}
      </summary>
      <h4 class="ds-mt-field ds-font-medium break-words">
        {{ interview.originalTicket.subject }}
      </h4>
      <p class="ds-mt-related whitespace-pre-wrap break-words">
        {{ interview.originalTicket.description || tx("Nessuna descrizione.") }}
      </p>
      <div
        v-if="interview.originalTicket.comments?.length"
        class="ds-mt-field ds-stack-related"
      >
        <p class="ds-type-metadata ds-font-semibold ds-text-muted">
          {{ tx("Commenti") }}
        </p>
        <div
          v-for="(comment, index) in interview.originalTicket.comments"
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
          <p class="whitespace-pre-wrap break-words">{{ comment.body }}</p>
        </div>
      </div>
    </details>
    <UForm
      :state="parsed"
      :schema="localizedSchema(schema)"
      class="ds-stack-field"
      @submit="if (recoveryReady) confirming = true;"
    >
      <div v-for="(draft, index) in drafts" :key="index" class="ds-stack-field">
        <template v-if="index === 0">
          <div
            v-if="drafts.length > 1"
            class="flex flex-wrap items-center justify-between ds-gap-related"
          >
            <div class="flex flex-wrap items-center ds-gap-related">
              <h4 class="ds-type-component ds-font-semibold">
                {{ tx("Ticket principale / Epic") }}
              </h4>
              <AppStatusBadge
                v-if="publishedTickets[index]"
                icon="i-lucide-circle-check"
                status="success"
                >{{ tx("Pubblicata") }}</AppStatusBadge
              >
            </div>
            <UButton
              v-if="publishedTickets[index]?.url"
              :to="publishedTickets[index]?.url"
              target="_blank"
              rel="noopener noreferrer"
              color="neutral"
              variant="link"
              size="sm"
              class="ds-inline-link"
              icon="i-lucide-external-link"
              >{{ tx("Apri ticket pubblicato") }}</UButton
            >
          </div>
          <UFormField name="title" :label="tx('Titolo proposto')" required
            ><AppInput
              v-model="draft.title"
              :maxlength="240"
              :disabled="busy || uncertain || !!publishedTickets[index]"
              class="w-full"
          /></UFormField>
          <UFormField
            name="description"
            :label="tx('Descrizione proposta')"
            required
            ><UTextarea
              v-model="draft.description"
              :maxlength="16000"
              :rows="drafts.length > 1 ? 8 : 12"
              :disabled="busy || uncertain || !!publishedTickets[index]"
              class="w-full"
          /></UFormField>
          <UFormField
            name="criteria"
            :label="tx('Criteri di accettazione')"
            :description="tx('Un criterio per riga.')"
            required
            ><UTextarea
              v-model="draft.criteria"
              :maxlength="30000"
              :rows="drafts.length > 1 ? 6 : 10"
              :disabled="busy || uncertain || !!publishedTickets[index]"
              class="w-full"
          /></UFormField>
          <UFormField
            name="openQuestions"
            :label="tx('Punti aperti')"
            :description="tx('Un punto per riga. Facoltativo.')"
            ><UTextarea
              v-model="draft.openQuestions"
              :maxlength="20000"
              :rows="4"
              :disabled="busy || uncertain || !!publishedTickets[index]"
              class="w-full"
          /></UFormField>
        </template>
        <details
          v-else
          class="ds-chat-details ds-bg-elevated ds-outline ds-border ds-radius-container ds-p-related"
        >
          <summary class="cursor-pointer">
            <span class="flex items-center justify-between ds-gap-related">
              <span class="flex min-w-0 flex-1 items-center ds-gap-related">
                <span class="ds-type-component ds-font-semibold shrink-0">
                  {{ tx("Sotto-task {value0}", { value0: index }) }}
                </span>
                <span
                  v-if="draft.title.trim()"
                  class="ds-type-body ds-text-muted min-w-0 truncate"
                  :title="draft.title.trim()"
                >
                  · {{ draft.title.trim() }}
                </span>
                <AppStatusBadge
                  v-if="publishedTickets[index]"
                  icon="i-lucide-circle-check"
                  status="success"
                  >{{ tx("Pubblicata") }}</AppStatusBadge
                >
              </span>
              <span class="flex items-center ds-gap-related shrink-0">
                <UButton
                  v-if="publishedTickets[index]?.url"
                  :to="publishedTickets[index]?.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  color="neutral"
                  variant="link"
                  size="sm"
                  class="ds-inline-link"
                  icon="i-lucide-external-link"
                  @click.stop
                  >{{ tx("Apri ticket pubblicato") }}</UButton
                >
                <UButton
                  v-if="!publishedTickets[index] && !uncertain"
                  type="button"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  icon="i-lucide-trash-2"
                  :disabled="busy"
                  @click.prevent.stop="removeTicket(index)"
                  >{{ tx("Rimuovi") }}</UButton
                >
                <UIcon
                  name="i-lucide-chevron-down"
                  class="ds-size-icon shrink-0 ds-chat-details-chevron"
                  aria-hidden="true"
                />
              </span>
            </span>
          </summary>
          <div class="ds-stack-field ds-mt-field">
            <UFormField
              :name="`additionalTickets.${index - 1}.title`"
              :label="tx('Titolo proposto')"
              required
              ><AppInput
                v-model="draft.title"
                :maxlength="240"
                :disabled="busy || uncertain || !!publishedTickets[index]"
                class="w-full"
            /></UFormField>
            <UFormField
              :name="`additionalTickets.${index - 1}.description`"
              :label="tx('Descrizione proposta')"
              required
              ><UTextarea
                v-model="draft.description"
                :maxlength="16000"
                :rows="8"
                :disabled="busy || uncertain || !!publishedTickets[index]"
                class="w-full"
            /></UFormField>
            <UFormField
              :name="`additionalTickets.${index - 1}.criteria`"
              :label="tx('Criteri di accettazione')"
              :description="tx('Un criterio per riga.')"
              required
              ><UTextarea
                v-model="draft.criteria"
                :maxlength="30000"
                :rows="6"
                :disabled="busy || uncertain || !!publishedTickets[index]"
                class="w-full"
            /></UFormField>
            <UFormField
              :name="`additionalTickets.${index - 1}.openQuestions`"
              :label="tx('Punti aperti')"
              :description="tx('Un punto per riga. Facoltativo.')"
              ><UTextarea
                v-model="draft.openQuestions"
                :maxlength="20000"
                :rows="4"
                :disabled="busy || uncertain || !!publishedTickets[index]"
                class="w-full"
            /></UFormField>
          </div>
        </details>
      </div>
      <UAlert
        v-if="!uncertain && hasOpenQuestions"
        color="warning"
        :title="tx('Ci sono punti aperti nella proposta')"
        :description="
          tx(
            'Puoi comunque pubblicare come bozza: i punti aperti verranno inclusi nel ticket.',
          )
        "
      />
      <div v-if="needsRecovery" class="ds-stack-field">
        <p class="ds-type-body ds-text-muted">
          {{
            tx(
              "Controlla nel ticketing l’operazione incerta prima di continuare. I ticket già confermati non verranno reinviati.",
            )
          }}
        </p>
        <UFormField :label="tx('Esito della verifica esterna')" required>
          <AppSelectMenu
            v-model="recoveryChoice"
            :disabled="busy"
            :items="[
              {
                value: 'found',
                label: tx('Ho trovato il ticket con le modifiche previste'),
              },
              {
                value: 'absent',
                label: tx(
                  'Ho verificato che l’operazione non è stata applicata',
                ),
              },
            ]"
            class="w-full"
          />
        </UFormField>
        <UFormField
          v-if="recoveryChoice === 'found'"
          :label="tx('ID numerico del ticket da recuperare')"
          required
        >
          <AppInput
            v-model="recoveredTicketId"
            :disabled="busy"
            inputmode="numeric"
            :maxlength="15"
            class="w-full"
          />
        </UFormField>
      </div>
      <AppFormActions
        ><UButton
          type="submit"
          :disabled="busy || !recoveryReady"
          :loading="busy"
          >{{ submitLabel }}</UButton
        ></AppFormActions
      >
    </UForm>
    <p v-if="uncertain" role="status" class="ds-type-metadata ds-text-muted">
      <em>{{
        tx(
          "Esito della pubblicazione incerto. Controlla il ticketing esterno prima di riprovare per evitare duplicati.",
        )
      }}</em>
    </p>
    <AppConfirmModal
      v-if="uncertain"
      v-model:open="confirming"
      :title="retryLabel"
      :body="
        tx(
          'Controlla il sistema di ticketing esterno prima di riprovare, per evitare di creare duplicati.',
        )
      "
      :confirmation-text="tx('RIPROVA')"
      :confirm-label="retryLabel"
      :cancel-label="tx('Annulla')"
      confirm-color="primary"
      confirmation-tone="warning"
      :busy="busy"
      @confirm="retryPublication"
    />
    <AppConfirmModal
      v-else-if="interview.mode === 'existing'"
      v-model:open="confirming"
      :title="tx('Conferma aggiornamento')"
      :body="
        tx(
          drafts.length > 1
            ? consolidateSubtasks
              ? 'Verrà aggiornato un solo ticket con i sotto-task nella descrizione.'
              : 'Verrà aggiornato il ticket esterno e creati i sotto-task indicati nella proposta.'
            : hasOpenQuestions
              ? 'Verranno sostituiti titolo e descrizione del ticket esterno con la proposta salvata, i criteri di accettazione e i punti aperti ancora da chiarire.'
              : 'Verranno sostituiti titolo e descrizione del ticket esterno con la proposta salvata e i criteri di accettazione.',
        )
      "
      :confirmation-text="tx('AGGIORNA')"
      :confirm-label="submitLabel"
      :cancel-label="tx('Annulla')"
      confirm-color="primary"
      confirmation-tone="positive"
      :busy="busy"
      @confirm="
        confirming = false;
        emit('command', {
          action: 'publish',
          revision: interview.revision,
          confirmed: true,
          proposal: parsed,
        });
      "
    />
    <AppConfirmModal
      v-else
      v-model:open="confirming"
      :title="tx('Conferma pubblicazione')"
      :body="publishConfirmBody"
      :confirmation-text="tx('PUBBLICA')"
      :confirm-label="tx('Conferma e pubblica')"
      :cancel-label="tx('Annulla')"
      confirm-color="primary"
      confirmation-tone="positive"
      :busy="busy"
      @confirm="
        confirming = false;
        emit('command', {
          action: 'publish',
          revision: interview.revision,
          confirmed: true,
          proposal: parsed,
        });
      "
    >
      <UAlert
        v-if="hasOpenQuestions"
        color="warning"
        :title="tx('Ci sono punti aperti nella proposta')"
        :description="
          tx(
            'Puoi comunque pubblicare come bozza: i punti aperti verranno inclusi nel ticket.',
          )
        "
      />
    </AppConfirmModal>
  </div>
</template>
