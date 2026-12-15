<script setup lang="ts">
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  smtpSchema,
  type SmtpInput,
  type SmtpSettings,
} from "#shared/schemas/smtp";
const { tx, localizedSchema } = useAppLocale();
const { identity } = useIdentity();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const client = useQueryClient();
const action = useAction();
const confirmingPasswordRemoval = ref(false);
const state = reactive<SmtpInput>({
  revision: 0,
  enabled: false,
  host: "",
  port: 587,
  secure: false,
  username: "",
  sender: "",
  password: "",
  clearPassword: false,
});
const saved = ref(false);
const query = useQuery(
  computed(() => ({
    queryKey: ["smtp", scope],
    meta: { ssr: true },
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      request<SmtpSettings>("/api/admin/smtp", { signal, retry: 0 }),
    enabled:
      identity.value?.state === "authenticated" &&
      identity.value.user?.isAdmin === true,
  })),
);
onServerPrefetch(async () => {
  if (identity.value?.user?.isAdmin)
    await query.suspense().catch(() => undefined);
});
watch(
  query.data,
  (value) => {
    if (value)
      Object.assign(state, {
        revision: value.revision,
        enabled: value.enabled,
        host: value.host,
        port: value.port,
        secure: value.secure,
        username: value.username,
        sender: value.sender,
      });
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  state.password = "";
});
function requestSave() {
  if (state.clearPassword) confirmingPasswordRemoval.value = true;
  else void submit();
}
async function submit() {
  saved.value = false;
  await action.run(async () => {
    await request("/api/admin/smtp", {
      method: "PUT",
      body: smtpSchema.parse(state),
      retry: 0,
    });
    state.password = "";
    state.clearPassword = false;
    confirmingPasswordRemoval.value = false;
    await query.refetch();
    await client.invalidateQueries({
      predicate: (q) =>
        (q.queryKey[0] === "admin" || q.queryKey[0] === "invitations") &&
        q.queryKey[1] === scope,
    });
    saved.value = true;
  });
}
</script>
<template>
  <AppSection
    variant="divided"
    :title="tx('Invio email')"
    :description="
      tx('Configura il server SMTP usato per inviare gli inviti via email.')
    "
  >
    <div class="min-w-0 ds-width-form ds-stack-field">
      <AppNotice
        color="error"
        :description="
          action.error.value ||
          (query.error.value
            ? tx('Impossibile caricare le impostazioni SMTP.')
            : '')
        "
      />
      <UForm
        v-if="query.data.value"
        :schema="localizedSchema(smtpSchema)"
        :state="state"
        class="ds-stack-section"
        @submit="requestSave"
      >
        <UCheckbox
          v-model="state.enabled"
          :label="tx('Usa SMTP dedicato per questa organizzazione')"
        />
        <p v-if="!state.enabled" class="ds-type-body ds-text-muted">
          {{
            query.data.value.serverConfigured
              ? tx("Viene usata la configurazione SMTP del server.")
              : tx("SMTP del server non configurato.")
          }}
        </p>
        <template v-if="state.enabled">
          <div class="grid ds-gap-field sm:ds-grid-role">
            <UFormField :label="tx('Server SMTP')" name="host" required
              ><AppInput v-model="state.host" class="w-full" autocomplete="off"
            /></UFormField>
            <UFormField :label="tx('Porta')" name="port" required
              ><AppInput
                v-model.number="state.port"
                type="number"
                :min="1"
                :max="65535"
                class="w-full"
            /></UFormField>
          </div>
          <UCheckbox
            v-model="state.secure"
            :label="tx('TLS diretto (di solito porta 465)')"
          />
          <p class="ds-type-metadata ds-text-muted">
            {{
              tx(
                "Con TLS diretto disattivato, il server deve supportare STARTTLS.",
              )
            }}
          </p>
          <UFormField :label="tx('Mittente email')" name="sender" required
            ><AppInput v-model="state.sender" type="email" class="w-full"
          /></UFormField>
          <UFormField :label="tx('Nome utente SMTP')" name="username"
            ><AppInput
              v-model="state.username"
              autocomplete="off"
              class="w-full"
          /></UFormField>
          <UFormField
            :label="tx('Password SMTP')"
            name="password"
            :description="
              query.data.value.hasPassword
                ? tx('Password salvata. Lascia il campo vuoto per conservarla.')
                : undefined
            "
            ><AppInput
              v-model="state.password"
              type="password"
              autocomplete="new-password"
              :disabled="state.clearPassword"
              class="w-full"
          /></UFormField>
          <UCheckbox
            v-if="query.data.value.hasPassword"
            v-model="state.clearPassword"
            :label="tx('Rimuovi la password salvata')"
          />
        </template>
        <AppNotice
          v-if="saved"
          color="success"
          :title="tx('Impostazioni salvate.')"
        />
        <div>
          <UButton
            type="submit"
            :loading="action.busy.value"
            color="neutral"
            variant="outline"
            >{{ tx("Salva SMTP") }}</UButton
          >
        </div>
      </UForm>
    </div>
    <AppConfirmModal
      v-model:open="confirmingPasswordRemoval"
      :title="tx('Rimuovi la password salvata')"
      :confirmation-text="tx('RIMUOVI')"
      :confirm-label="tx('Rimuovi')"
      :cancel-label="tx('Annulla')"
      :busy="action.busy.value"
      :error="action.error.value"
      @confirm="submit"
    />
  </AppSection>
</template>
