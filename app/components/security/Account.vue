<script setup lang="ts">
const { designUi } = useDesignSystem();
const { tx, localizedSchema } = useAppLocale();
import { passwordSchema, totpSchema } from "~/schemas/identity";
const { identity } = useIdentity();
const {
  credentials,
  verification,
  qr,
  secret,
  backupCodes,
  verified,
  enrolling,
  busy,
  error,
  enable,
  verify,
  regenerate,
} = useAccountSecurity();
const title = computed(() =>
  enrolling.value
    ? tx("Configura la MFA")
    : verified.value
      ? tx("Codici di recupero")
      : tx("Sicurezza dell’account"),
);
</script>

<template>
  <section :class="enrolling || verified ? 'mx-auto ds-width-dialog' : ''">
    <AppPageHeading
      :title="title"
      :description="
        enrolling
          ? tx('Configura un’app autenticatore per completare l’accesso.')
          : undefined
      "
    />
    <SecurityRecoveryCodes
      v-if="verified && backupCodes.length"
      :codes="backupCodes"
      :email="identity?.user?.email || ''"
      @complete="backupCodes = []"
    />
    <AppSection v-else-if="enrolling">
      <template v-if="!qr">
        <h2 class="ds-type-section ds-font-semibold">
          {{ tx("Configura l’app autenticatore") }}
        </h2>
        <p class="ds-mt-compact ds-type-body ds-text-muted">
          {{
            tx(
              "Puoi usare Google Authenticator, 1Password o un’altra app compatibile con TOTP. Ti chiederemo un codice a 6 cifre.",
            )
          }}
        </p>
        <UForm
          :schema="localizedSchema(passwordSchema)"
          :state="credentials"
          class="ds-mt-section ds-stack-group"
          @submit="enable"
        >
          <UFormField
            :label="tx('Conferma la tua password')"
            name="password"
            required
            ><AppInput
              v-model="credentials.password"
              type="password"
              autocomplete="current-password"
              :maxlength="128"
              class="w-full"
              required
          /></UFormField>
          <AppNotice color="error" :description="error" />
          <AppFormActions
            ><UButton
              type="submit"
              :loading="busy"
              trailing-icon="i-lucide-arrow-right"
            >
              {{ tx("Collega autenticatore") }}
            </UButton></AppFormActions
          >
        </UForm>
      </template>
      <template v-else>
        <h2 class="ds-type-section ds-font-semibold">
          {{ tx("Scansiona e verifica") }}
        </h2>
        <p class="ds-mt-compact ds-type-body ds-text-muted">
          {{
            tx(
              "Inquadra il QR dalla tua app, poi inserisci il codice che compare. Usa la voce associata a questo QR.",
            )
          }}
        </p>
        <p class="ds-mt-related ds-type-metadata ds-text-muted">
          {{
            tx(
              "Se riprendi questa configurazione, il QR e la chiave rimangono gli stessi.",
            )
          }}
        </p>
        <img
          :src="qr"
          alt="QR per configurare l’app autenticatore"
          width="224"
          height="224"
          class="mx-auto ds-my-section ds-radius-container ds-bg-image"
        />
        <details class="ds-my-group ds-type-body">
          <summary class="cursor-pointer ds-font-medium">
            {{ tx("Non puoi scansionare il QR?") }}
          </summary>
          <p class="ds-mt-compact ds-text-muted">
            {{ tx("Inserisci questa chiave nell’app come codice TOTP:") }}
          </p>
          <code
            class="manual-secret ds-mt-related block ds-radius-container ds-bg-surface ds-p-compact break-all"
            >{{ secret }}</code
          >
        </details>
        <UForm
          :schema="localizedSchema(totpSchema)"
          :state="verification"
          class="ds-stack-group"
          @submit="verify"
        >
          <UFormField :label="tx('Codice a 6 cifre')" name="code" required
            ><AppInput
              v-model="verification.code"
              inputmode="numeric"
              :maxlength="6"
              autocomplete="one-time-code"
              class="w-full"
              :ui="designUi.otp"
              :placeholder="tx('000000')"
              required
          /></UFormField>
          <AppNotice color="error" :description="error" />
          <AppFormActions
            ><UButton
              type="submit"
              :loading="busy"
              trailing-icon="i-lucide-shield-check"
            >
              {{ tx("Attiva MFA") }}
            </UButton></AppFormActions
          >
        </UForm>
      </template>
    </AppSection>
    <div v-else class="w-full ds-stack-section">
      <AppSection variant="framed">
        <template #heading>
          <div class="flex items-center justify-between ds-gap-field">
            <h2
              class="flex items-center ds-gap-related ds-type-section ds-font-semibold"
            >
              <UIcon
                name="i-lucide-shield-check"
                class="ds-size-icon-large ds-text-link"
                aria-hidden="true"
              />{{ tx("App autenticatore") }}
            </h2>
            <AppStatusBadge icon="i-lucide-shield-check">{{
              tx("Attiva")
            }}</AppStatusBadge>
          </div>
        </template>
        <div class="ds-stack-section">
          <p class="ds-type-body ds-text-muted">
            {{
              tx(
                "La MFA è obbligatoria. A ogni nuovo accesso inserirai password e codice TOTP, oppure un codice di recupero.",
              )
            }}
          </p>
        </div>
      </AppSection>
      <AppSection variant="framed">
        <template #heading>
          <h2
            class="flex items-center ds-gap-related ds-type-section ds-font-semibold"
          >
            <UIcon
              name="i-lucide-key-round"
              class="ds-size-icon-large ds-text-link"
              aria-hidden="true"
            />{{ tx("Codici di recupero") }}
          </h2>
        </template>
        <div class="ds-stack-section">
          <p class="ds-type-body ds-text-muted">
            {{
              tx(
                "Hai esaurito o smarrito i codici? Generane di nuovi. Tutti i codici precedenti verranno invalidati.",
              )
            }}
          </p>
          <UForm
            :schema="localizedSchema(passwordSchema)"
            :state="credentials"
            class="w-full ds-stack-section"
            @submit="regenerate"
          >
            <UFormField
              :label="tx('Conferma la tua password')"
              name="password"
              class="w-full"
              required
            >
              <div
                class="flex flex-wrap items-center justify-between ds-gap-section"
              >
                <AppInput
                  v-model="credentials.password"
                  type="password"
                  autocomplete="current-password"
                  :maxlength="128"
                  class="w-full sm:ds-w-picker"
                  required
                />
                <AppFormActions
                  ><UButton
                    type="submit"
                    color="neutral"
                    variant="outline"
                    :loading="busy"
                  >
                    {{ tx("Genera nuovi codici") }}
                  </UButton></AppFormActions
                >
              </div>
            </UFormField>
            <AppNotice color="error" :description="error" />
          </UForm>
        </div>
      </AppSection>
    </div>
  </section>
</template>
