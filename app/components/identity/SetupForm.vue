<script setup lang="ts">
const { tx, localizedSchema } = useAppLocale();
const hydrationReady = useHydrationReady();
import { setupSchema } from "~/schemas/identity";
const { refreshIdentity } = useIdentity();
const router = useRouter();
const { run, busy, error } = useAction();
const state = reactive({
  instanceName: "",
  name: "",
  email: "",
  password: "",
  confirmation: "",
  bootstrapToken: "",
});
async function submit() {
  await run(async () => {
    const { confirmation: _confirmation, ...input } = setupSchema.parse(state);
    await $fetch("/api/setup", { method: "POST", body: input, retry: 0 });
    await $fetch("/api/auth/sign-in/email", {
      method: "POST",
      body: { email: input.email, password: input.password },
      retry: 0,
    });
    state.password = state.confirmation = state.bootstrapToken = "";
    await refreshIdentity();
    await router.replace("/security");
  });
}
onBeforeUnmount(() => {
  state.password = state.confirmation = state.bootstrapToken = "";
});
</script>

<template>
  <AppSection variant="framed">
    <div class="ds-mb-section ds-stack-related">
      <h2 class="ds-type-metric ds-font-semibold ds-tracking-tight">
        {{ tx("Crea il primo amministratore") }}
      </h2>
      <p class="ds-type-body ds-text-muted">
        {{ tx("Questo account potrà gestire tutta l’installazione.") }}
      </p>
    </div>
    <UForm
      :disabled="!hydrationReady"
      :schema="localizedSchema(setupSchema)"
      :state="state"
      class="ds-stack-group"
      @submit="submit"
    >
      <UFormField :label="tx('Nome dello spazio')" name="instanceName" required
        ><AppInput
          v-model="state.instanceName"
          :maxlength="120"
          autocomplete="organization"
          class="w-full"
          :placeholder="tx('La tua organizzazione')"
          required
      /></UFormField>
      <div class="grid ds-gap-group sm:grid-cols-2">
        <UFormField :label="tx('Il tuo nome')" name="name" required
          ><AppInput
            v-model="state.name"
            :maxlength="120"
            autocomplete="name"
            class="w-full"
            required
        /></UFormField>
        <UFormField :label="tx('Email personale')" name="email" required
          ><AppInput
            v-model="state.email"
            type="email"
            autocomplete="email"
            class="w-full"
            required
        /></UFormField>
      </div>
      <UFormField :label="tx('Password')" name="password" required
        ><AppInput
          v-model="state.password"
          type="password"
          :minlength="12"
          :maxlength="128"
          autocomplete="new-password"
          :placeholder="tx('Almeno 12 caratteri')"
          class="w-full"
          required
      /></UFormField>
      <UFormField :label="tx('Conferma password')" name="confirmation" required
        ><AppInput
          v-model="state.confirmation"
          type="password"
          :minlength="12"
          :maxlength="128"
          autocomplete="new-password"
          class="w-full"
          required
      /></UFormField>
      <UFormField
        :label="tx('Codice di installazione')"
        name="bootstrapToken"
        :description="
          tx('È il valore FORGIA_BOOTSTRAP_TOKEN configurato sul server.')
        "
        required
        ><AppInput
          v-model="state.bootstrapToken"
          type="password"
          :maxlength="256"
          autocomplete="off"
          class="w-full"
          required
      /></UFormField>
      <AppNotice color="error" :description="error" />
      <UButton
        type="submit"
        :disabled="!hydrationReady"
        block
        :loading="busy"
        trailing-icon="i-lucide-arrow-right"
      >
        {{ tx("Crea account e continua") }}
      </UButton>
    </UForm>
    <p class="ds-mt-group text-center ds-type-metadata ds-text-muted">
      {{ tx("Nel prossimo passo attiverai la MFA obbligatoria.") }}
    </p>
  </AppSection>
</template>
