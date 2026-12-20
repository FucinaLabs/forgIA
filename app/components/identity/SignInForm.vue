<script setup lang="ts">
const { designUi } = useDesignSystem();
const { tx, localizedSchema } = useAppLocale();
const hydrationReady = useHydrationReady();
import { recoverySchema, signInSchema, totpSchema } from "~/schemas/identity";
const { refreshIdentity } = useIdentity();
const router = useRouter();
const { run, busy, error } = useAction();
const state = reactive({ email: "", password: "", code: "" });
const challenge = ref(false);
const recovery = ref(false);
const schema = computed(() =>
  challenge.value
    ? recovery.value
      ? recoverySchema
      : totpSchema
    : signInSchema,
);

async function submit() {
  await run(async () => {
    if (challenge.value) {
      await $fetch(
        `/api/auth/two-factor/${recovery.value ? "verify-backup-code" : "verify-totp"}`,
        { method: "POST", body: { code: state.code.trim() }, retry: 0 },
      );
      state.code = "";
      const current = await refreshIdentity();
      await router.replace(current.state === "enroll" ? "/security" : "/");
      return;
    }
    const result = await $fetch<{ twoFactorRedirect?: boolean }>(
      "/api/auth/sign-in/email",
      {
        method: "POST",
        body: { email: state.email, password: state.password },
        retry: 0,
      },
    );
    state.password = "";
    if (result.twoFactorRedirect) {
      challenge.value = true;
      return;
    }
    await refreshIdentity();
    await router.replace("/security");
  });
}
function restart() {
  challenge.value = recovery.value = false;
  state.password = state.code = error.value = "";
}
onBeforeUnmount(() => {
  state.password = state.code = "";
});
</script>

<template>
  <AppSection variant="framed">
    <div class="ds-p-related">
      <div class="ds-mb-section ds-stack-related">
        <h1 class="ds-type-metric ds-font-semibold ds-tracking-tight">
          {{ challenge ? tx("Verifica la tua identità") : tx("Accedi") }}
        </h1>
        <p class="ds-type-body ds-text-muted">
          {{
            challenge
              ? recovery
                ? tx("Usa uno dei codici che hai conservato.")
                : tx("Apri la tua app autenticatore.")
              : tx("Inserisci le credenziali del tuo account.")
          }}
        </p>
      </div>
      <UForm
        :disabled="!hydrationReady"
        :key="challenge ? String(recovery) : 'password'"
        :schema="localizedSchema(schema)"
        :state="state"
        class="ds-stack-group"
        @submit="submit"
      >
        <template v-if="!challenge">
          <UFormField :label="tx('Email')" name="email" required
            ><AppInput
              v-model="state.email"
              type="email"
              autocomplete="username"
              class="w-full"
              :placeholder="tx('nome@organizzazione.it')"
              required
          /></UFormField>
          <UFormField :label="tx('Password')" name="password" required
            ><AppInput
              v-model="state.password"
              type="password"
              autocomplete="current-password"
              :maxlength="128"
              class="w-full"
              :placeholder="tx('La tua password')"
              required
          /></UFormField>
        </template>
        <template v-else>
          <p class="ds-type-body ds-text-muted">{{ state.email }}</p>
          <UFormField
            :label="
              recovery ? tx('Codice di recupero') : tx('Codice a 6 cifre')
            "
            name="code"
            required
          >
            <AppInput
              v-model="state.code"
              :inputmode="recovery ? 'text' : 'numeric'"
              :maxlength="recovery ? 30 : 6"
              autocomplete="one-time-code"
              :placeholder="recovery ? 'xxxxx-xxxxx' : tx('000000')"
              class="w-full"
              :ui="designUi.otp"
              required
            />
          </UFormField>
        </template>
        <AppNotice color="error" :description="error" />
        <UButton
          type="submit"
          :disabled="!hydrationReady"
          block
          :loading="busy"
          trailing-icon="i-lucide-arrow-right"
          >{{ challenge ? tx("Verifica e accedi") : tx("Continua") }}</UButton
        >
      </UForm>
      <div v-if="challenge" class="ds-mt-field grid ds-gap-micro">
        <UButton
          block
          variant="link"
          :disabled="busy"
          @click="
            recovery = !recovery;
            state.code = '';
            error = '';
          "
          >{{
            recovery
              ? tx("Usa l’app autenticatore")
              : tx("Non hai l’app? Usa un codice di recupero")
          }}</UButton
        >
        <UButton
          block
          color="neutral"
          variant="link"
          :disabled="busy"
          @click="restart"
        >
          {{ tx("Torna all’accesso") }}
        </UButton>
        <p
          v-if="recovery"
          class="text-center ds-type-metadata ds-text-muted ds-mt-compact"
        >
          {{
            tx(
              "Se hai perso sia l’app che i codici di recupero, chiedi a un amministratore di reimpostare la MFA.",
            )
          }}
        </p>
      </div>
      <div v-else class="ds-mt-field ds-stack-field">
        <UButton block variant="link" to="/recovery">{{
          tx("Password dimenticata?")
        }}</UButton>
        <p class="text-center ds-type-metadata ds-text-muted">
          {{ tx("ForgIA è accessibile solo su invito.") }} <br />
          {{ tx("Per un account, contatta un amministratore.") }}
        </p>
      </div>
    </div>
  </AppSection>
</template>
