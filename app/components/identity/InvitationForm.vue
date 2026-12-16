<script setup lang="ts">
const { tx, localizedSchema, formatDate } = useAppLocale();
import { acceptInvitationSchema } from "~/schemas/identity";

const { identity, refreshIdentity, clearIdentity } = useIdentity();
const router = useRouter();
const { run, busy, error } = useAction();
const token = ref("");
const invite = ref<{
  email: string;
  expiresAt: string;
  existingAccount: boolean;
  organizationName: string;
} | null>(null);
const company = ref("");
const companyCookie = useCookie<string | null>("forgia-organization", {
  sameSite: "lax",
  maxAge: 31536000,
});
const existingPassword = ref("");
const code = ref("");
const needsMfa = ref(false);
async function acceptExisting() {
  await run(async () => {
    if (
      identity.value?.state !== "authenticated" ||
      identity.value.user?.email !== invite.value?.email
    ) {
      if (needsMfa.value) {
        await $fetch("/api/auth/two-factor/verify-totp", {
          method: "POST",
          body: { code: code.value },
          retry: 0,
        });
      } else {
        const result = await $fetch<{ twoFactorRedirect?: boolean }>(
          "/api/auth/sign-in/email",
          {
            method: "POST",
            body: {
              email: invite.value!.email,
              password: existingPassword.value,
            },
            retry: 0,
          },
        );
        existingPassword.value = "";
        if (result.twoFactorRedirect) {
          needsMfa.value = true;
          return;
        }
      }
    }
    await $fetch("/api/invitations/accept", {
      method: "POST",
      headers: company.value ? { "x-forgia-organization": company.value } : {},
      body: { token: token.value },
      retry: 0,
    });
    if (company.value) companyCookie.value = company.value;
    token.value = code.value = "";
    clearIdentity();
    await refreshIdentity(company.value || undefined);
    await router.replace("/");
  });
}
const state = reactive({ name: "", password: "", confirmation: "" });
const loading = ref(true);

onMounted(async () => {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  token.value = fragment.get("token") || "";
  company.value = fragment.get("company") || "";
  window.history.replaceState(null, "", window.location.pathname);
  if (!token.value) {
    error.value = tx(
      "Il link non contiene un invito. Apri il link ricevuto dall’amministratore.",
    );
    loading.value = false;
    return;
  }
  await run(async () => {
    invite.value = await $fetch("/api/invitations/preview", {
      method: "POST",
      headers: company.value ? { "x-forgia-organization": company.value } : {},
      body: { token: token.value },
      retry: 0,
    });
  });
  loading.value = false;
});

async function submit() {
  if (!invite.value) return;
  await run(async () => {
    const { confirmation: _confirmation, ...person } =
      acceptInvitationSchema.parse(state);
    await $fetch("/api/invitations/accept", {
      method: "POST",
      headers: company.value ? { "x-forgia-organization": company.value } : {},
      body: { ...person, token: token.value, email: invite.value!.email },
      retry: 0,
    });
    await $fetch("/api/auth/sign-in/email", {
      method: "POST",
      body: { email: invite.value!.email, password: person.password },
      retry: 0,
    });
    if (company.value) companyCookie.value = company.value;
    state.password = state.confirmation = token.value = "";
    clearIdentity();
    await refreshIdentity(company.value || undefined);
    await router.replace("/sicurezza");
  });
}
onBeforeUnmount(() => {
  token.value =
    state.password =
    state.confirmation =
    existingPassword.value =
    code.value =
      "";
});
</script>

<template>
  <AppSection variant="framed">
    <AppPageHeading :title="tx('Accetta l’invito')" />
    <p v-if="loading" role="status" class="ds-type-body ds-text-muted">
      {{ tx("Verifica dell’invito…") }}
    </p>
    <UForm
      v-if="invite && !invite.existingAccount"
      :schema="localizedSchema(acceptInvitationSchema)"
      :state="state"
      class="ds-stack-group"
      @submit="submit"
    >
      <UFormField
        :label="tx('Email invitata')"
        :description="tx('Questo invito è riservato a questa email.')"
        ><AppInput
          :model-value="invite.email"
          type="email"
          readonly
          autocomplete="email"
          class="w-full"
      /></UFormField>
      <UFormField :label="tx('Il tuo nome')" name="name" required
        ><AppInput
          v-model="state.name"
          :maxlength="120"
          autocomplete="name"
          class="w-full"
          required
      /></UFormField>
      <UFormField :label="tx('Scegli una password')" name="password" required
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
      <p class="ds-type-metadata ds-text-muted">
        {{ tx("Scade il") }} {{ formatDate(invite.expiresAt) }}
        {{
          tx(
            ". Dopo la creazione dell’account configurerai l’app autenticatore.",
          )
        }}
      </p>
      <UButton
        type="submit"
        block
        :loading="busy"
        trailing-icon="i-lucide-arrow-right"
      >
        {{ tx("Accetta invito e continua") }}
      </UButton>
    </UForm>
    <form
      v-if="invite?.existingAccount"
      class="ds-stack-group"
      @submit.prevent="acceptExisting"
    >
      <p class="ds-type-body">
        {{
          tx("Invito a {organization}", {
            organization: invite.organizationName,
          })
        }}
        ·
        {{ invite.email }}
      </p>
      <template
        v-if="
          identity?.state !== 'authenticated' ||
          identity.user?.email !== invite.email
        "
      >
        <UFormField v-if="!needsMfa" :label="tx('Password')" required
          ><AppInput
            v-model="existingPassword"
            type="password"
            autocomplete="current-password"
            required
            class="w-full"
        /></UFormField>
        <UFormField v-else :label="tx('Codice a 6 cifre')" required
          ><AppInput
            v-model="code"
            inputmode="numeric"
            autocomplete="one-time-code"
            pattern="[0-9]{6}"
            :maxlength="6"
            required
            class="w-full"
        /></UFormField>
      </template>
      <UButton type="submit" :loading="busy">{{
        tx("Accetta invito e continua")
      }}</UButton>
    </form>
    <AppNotice color="error" :description="error" />
    <UButton v-if="!loading && !invite" to="/accesso" variant="link" block>
      {{ tx("Vai all’accesso") }}
    </UButton>
  </AppSection>
</template>
