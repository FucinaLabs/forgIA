<script setup lang="ts">
import type { AdminRecoveryMode } from "~/types/recovery";

const props = defineProps<{
  person?: { id: string; name: string; email: string };
  smtpConfigured: boolean;
}>();
const emit = defineEmits<{ close: []; updated: [] }>();

const { tx } = useAppLocale();
const request = useOrganizationFetch();
const { run, busy, error } = useAction();

const mode = ref<AdminRecoveryMode>("reset-mfa");
const delivery = ref<"link" | "email">("link");
const link = ref("");
const copied = ref(false);
const resultNotice = ref("");
const resultError = ref(false);

const modes = computed(() => [
  { label: tx("Reimposta MFA (mantieni password)"), value: "reset-mfa" },
  { label: tx("Link per reimpostare la password"), value: "password-link" },
  { label: tx("Link completo (password + reset MFA)"), value: "full-link" },
]);

const deliveries = computed(() => [
  { label: tx("Crea link da condividere"), value: "link" },
  {
    label: props.smtpConfigured
      ? tx("Invia per email")
      : tx("Invia per email (configura SMTP)"),
    value: "email",
    disabled: !props.smtpConfigured,
  },
]);

function resetState() {
  mode.value = "reset-mfa";
  delivery.value = "link";
  link.value = "";
  copied.value = false;
  resultNotice.value = "";
  resultError.value = false;
  error.value = "";
}

watch(
  () => props.person?.id,
  () => {
    resetState();
  },
);

async function submit() {
  if (!props.person) return;
  await run(async () => {
    const result = await request<{
      mode: AdminRecoveryMode;
      link?: string;
      emailStatus?: "not-requested" | "sent" | "failed";
    }>(`/api/admin/people/${props.person!.id}/recovery`, {
      method: "POST",
      body: {
        mode: mode.value,
        delivery: mode.value === "reset-mfa" ? "link" : delivery.value,
      },
      retry: 0,
    });
    copied.value = false;
    link.value = result.link || "";
    resultError.value = result.emailStatus === "failed";
    if (result.mode === "reset-mfa") {
      resultNotice.value = tx(
        "MFA reimpostata. L’utente dovrà configurare una nuova app autenticatore al prossimo accesso.",
      );
      emit("updated");
      return;
    }
    resultNotice.value =
      result.emailStatus === "sent"
        ? tx("Link di recupero inviato per email.")
        : result.emailStatus === "failed"
          ? tx(
              "Invio email non riuscito. Puoi condividere il link generato qui sotto.",
            )
          : tx(
              "Link di recupero creato. Condividilo in modo sicuro con la persona.",
            );
  });
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(link.value);
    copied.value = true;
  } catch {
    copied.value = false;
  }
}

onBeforeUnmount(resetState);
</script>

<template>
  <AppModal
    :open="!!person"
    :busy="busy"
    size="sm"
    :title="tx('Recupero accesso · {value0}', { value0: person?.name || '' })"
    :description="person?.email"
    @update:open="!$event && emit('close')"
  >
    <template #body>
      <div class="ds-stack-field">
        <UFormField :label="tx('Operazione di recupero')">
          <AppSelectMenu
            v-model="mode"
            :items="modes"
            :disabled="busy"
            class="w-full"
          />
        </UFormField>
        <UFormField v-if="mode !== 'reset-mfa'" :label="tx('Consegna')">
          <AppSelectMenu
            v-model="delivery"
            :items="deliveries"
            :disabled="busy"
            class="w-full"
          />
        </UFormField>
        <p class="ds-type-metadata ds-text-muted">
          {{
            mode === "reset-mfa"
              ? tx(
                  "Disattiva la verifica a due fattori attuale e chiude tutte le sessioni attive dell’utente.",
                )
              : mode === "full-link"
                ? tx(
                    "Genera un link monouso valido 24 ore che reimposta la password e azzera la MFA.",
                  )
                : tx(
                    "Genera un link monouso valido 24 ore per reimpostare solo la password.",
                  )
          }}
        </p>
        <AppNotice color="error" :description="error" />
        <AppNotice
          v-if="resultNotice"
          :color="resultError ? 'warning' : 'success'"
          :title="resultNotice"
        />
        <div v-if="link" class="ds-stack-compact">
          <UFormField :label="tx('Link personale di recupero')">
            <AppInput :model-value="link" readonly class="w-full" />
          </UFormField>
          <AppFormActions>
            <UButton
              color="neutral"
              variant="outline"
              icon="i-lucide-copy"
              @click="copyLink"
            >
              {{ copied ? tx("Link copiato") : tx("Copia link") }}
            </UButton>
          </AppFormActions>
        </div>
        <AppFormActions>
          <UButton
            color="neutral"
            variant="outline"
            :disabled="busy"
            @click="emit('close')"
          >
            {{ tx("Chiudi") }}
          </UButton>
          <UButton :loading="busy" @click="submit">
            {{ tx("Esegui recupero") }}
          </UButton>
        </AppFormActions>
      </div>
    </template>
  </AppModal>
</template>
