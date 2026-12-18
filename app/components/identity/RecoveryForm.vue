<script setup lang="ts">
import { recoveryRequestSchema, recoveryResetSchema } from "~/schemas/identity";

const { tx, localizedSchema, formatDate } = useAppLocale();
const { run, busy, error } = useAction();

const token = ref("");
const loading = ref(true);
const preview = ref<{ resetMfa: boolean; expiresAt: string } | null>(null);
const requestSent = ref(false);
const completed = ref<{ resetMfa: boolean } | null>(null);

const requestState = reactive({ email: "" });
const resetState = reactive({ password: "", confirmation: "" });

async function loadTokenFromHash() {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const found = fragment.get("token") || "";
  if (found) {
    token.value = found;
    completed.value = null;
    requestSent.value = false;
    window.history.replaceState(null, "", window.location.pathname);
    await run(async () => {
      preview.value = await $fetch("/api/recovery/preview", {
        method: "POST",
        body: { token: token.value },
        retry: 0,
      });
    });
  }
  loading.value = false;
}

function onHashChange() {
  void loadTokenFromHash();
}

onMounted(async () => {
  window.addEventListener("hashchange", onHashChange);
  await loadTokenFromHash();
});

async function submitRequest() {
  await run(async () => {
    await $fetch("/api/recovery/request", {
      method: "POST",
      body: { email: requestState.email },
      retry: 0,
    });
    requestSent.value = true;
  });
}

async function submitReset() {
  await run(async () => {
    const result = await $fetch<{ resetMfa: boolean }>(
      "/api/recovery/complete",
      {
        method: "POST",
        body: { token: token.value, password: resetState.password },
        retry: 0,
      },
    );
    token.value = "";
    resetState.password = "";
    resetState.confirmation = "";
    completed.value = result;
  });
}

onBeforeUnmount(() => {
  window.removeEventListener("hashchange", onHashChange);
  token.value = "";
  resetState.password = "";
  resetState.confirmation = "";
});
</script>

<template>
  <AppSection variant="framed">
    <div class="ds-p-related">
      <div class="ds-mb-section ds-stack-related">
        <UIcon
          :name="token ? 'i-lucide-lock-keyhole' : 'i-lucide-life-buoy'"
          class="ds-mb-compact ds-size-avatar ds-text-link"
          aria-hidden="true"
        />
        <h1 class="ds-type-metric ds-font-semibold ds-tracking-tight">
          {{
            completed
              ? tx("Password aggiornata")
              : token
                ? tx("Imposta una nuova password")
                : tx("Recupero accesso")
          }}
        </h1>
        <p class="ds-type-body ds-text-muted">
          {{
            completed
              ? completed.resetMfa
                ? tx(
                    "Accedi con la nuova password e configura una nuova app autenticatore.",
                  )
                : tx("Ora puoi accedere con la tua nuova password.")
              : token
                ? preview?.resetMfa
                  ? tx(
                      "Questo link reimposta sia la password sia l’autenticazione a due fattori.",
                    )
                  : tx("Scegli una nuova password di almeno 12 caratteri.")
                : tx(
                    "Inserisci la tua email per ricevere un link di recupero se l’invio email è configurato.",
                  )
          }}
        </p>
      </div>

      <p v-if="loading" role="status" class="ds-type-body ds-text-muted">
        {{ tx("Verifica del link in corso…") }}
      </p>

      <template v-else-if="completed">
        <UButton block to="/login" trailing-icon="i-lucide-arrow-right">
          {{ tx("Vai all’accesso") }}
        </UButton>
      </template>

      <template v-else-if="token">
        <AppNotice color="error" v-if="!preview" :description="error" />
        <template v-else>
          <p class="ds-mb-field ds-type-metadata ds-text-muted">
            {{
              tx("Il link scade il {value0}.", {
                value0: formatDate(preview.expiresAt),
              })
            }}
          </p>
          <UForm
            :schema="localizedSchema(recoveryResetSchema)"
            :state="resetState"
            class="ds-stack-group"
            @submit="submitReset"
          >
            <UFormField :label="tx('Nuova password')" name="password" required>
              <AppInput
                v-model="resetState.password"
                type="password"
                autocomplete="new-password"
                :maxlength="128"
                class="w-full"
                :placeholder="tx('Almeno 12 caratteri')"
                required
              />
            </UFormField>
            <UFormField
              :label="tx('Conferma password')"
              name="confirmation"
              required
            >
              <AppInput
                v-model="resetState.confirmation"
                type="password"
                autocomplete="new-password"
                :maxlength="128"
                class="w-full"
                :placeholder="tx('Ripeti la password')"
                required
              />
            </UFormField>
            <AppNotice color="error" :description="error" />
            <UButton type="submit" block :loading="busy">
              {{ tx("Aggiorna password") }}
            </UButton>
          </UForm>
        </template>
        <UButton
          block
          color="neutral"
          variant="link"
          to="/login"
          class="ds-mt-field"
        >
          {{ tx("Torna all’accesso") }}
        </UButton>
      </template>

      <template v-else>
        <template v-if="requestSent">
          <AppNotice
            color="success"
            :title="tx('Richiesta elaborata')"
            :description="
              tx(
                'Se l’account esiste e l’invio email è configurato, riceverai un link di recupero entro pochi minuti. Se hai perso anche l’app autenticatore o non ricevi l’email, contatta un amministratore.',
              )
            "
          />
        </template>
        <UForm
          v-else
          :schema="localizedSchema(recoveryRequestSchema)"
          :state="requestState"
          class="ds-stack-group"
          @submit="submitRequest"
        >
          <UFormField :label="tx('Email')" name="email" required>
            <AppInput
              v-model="requestState.email"
              type="email"
              autocomplete="username"
              class="w-full"
              :placeholder="tx('nome@organizzazione.it')"
              required
            />
          </UFormField>
          <AppNotice color="error" :description="error" />
          <UButton type="submit" block :loading="busy">
            {{ tx("Invia link di recupero") }}
          </UButton>
        </UForm>
        <UButton
          block
          color="neutral"
          variant="link"
          to="/login"
          class="ds-mt-field"
        >
          {{ tx("Torna all’accesso") }}
        </UButton>
      </template>
    </div>
  </AppSection>
</template>
