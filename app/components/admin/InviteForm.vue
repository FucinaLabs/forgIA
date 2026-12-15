<script setup lang="ts">
const request = useOrganizationFetch();
const actorScope = useOrganizationScope();
const { tx, localizedSchema } = useAppLocale();
import type { AdminOverview } from "#shared/types/identity";
import { createInvitationSchema } from "~/schemas/identity";
import { adminKeys } from "~/queries/admin";
import { isAccessError } from "~/utils/errors";
const props = defineProps<{ settings: AdminOverview["settings"] }>();
const { identity, refreshIdentity } = useIdentity();
const { $queryClient } = useNuxtApp();
const { run, busy, error } = useAction();
const emit = defineEmits<{ busy: [value: boolean] }>();
watch(busy, (value) => emit("busy", value), { flush: "sync" });
const state = reactive({ email: "", delivery: "link" as "link" | "email" });
const link = ref("");
const notice = ref("");
const deliveryFailed = ref(false);
const copied = ref(false);
const deliveries = computed(() => [
  {
    get label() {
      return tx("Crea link da condividere");
    },
    value: "link",
  },
  {
    label: props.settings.smtpConfigured
      ? tx("Invia per email")
      : tx("Invia per email (configura SMTP)"),
    value: "email",
    disabled: !props.settings.smtpConfigured,
  },
]);
async function submit() {
  await run(async () => {
    // This response contains a credential: deliberately bypass the mutation cache.
    const result = await request<{ link: string; emailStatus: string }>(
      "/api/invitations",
      { method: "POST", body: createInvitationSchema.parse(state), retry: 0 },
    ).catch(async (cause) => {
      if (isAccessError(cause)) await refreshIdentity().catch(() => undefined);
      throw cause;
    });
    link.value = result.link;
    copied.value = false;
    deliveryFailed.value = result.emailStatus === "failed";
    notice.value =
      result.emailStatus === "sent"
        ? tx("Invito inviato per email.")
        : result.emailStatus === "failed"
          ? tx(
              "Invio email non riuscito. Puoi condividere il link oppure creare un nuovo invito.",
            )
          : tx(
              "Invito creato. Copia e condividi il link con la persona invitata.",
            );
    state.email = "";
    if (identity.value?.user?.isAdmin)
      await $queryClient.invalidateQueries({
        queryKey: adminKeys.all(actorScope),
      });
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
function hide() {
  link.value = notice.value = "";
  copied.value = false;
}
onBeforeUnmount(hide);
</script>

<template>
  <div class="flex min-w-0 flex-col ds-gap-section">
    <section class="min-w-0 ds-stack-field">
      <p class="ds-mt-related ds-type-body ds-text-muted">
        {{ tx("L’invito è personale e non concede il ruolo amministratore.") }}
      </p>
      <UForm
        :schema="localizedSchema(createInvitationSchema)"
        :state="state"
        class="ds-mt-group ds-stack-group"
        @submit="submit"
      >
        <UFormField :label="tx('Email')" name="email" required
          ><AppInput
            v-model="state.email"
            type="email"
            autocomplete="off"
            :placeholder="tx('nome@organizzazione.it')"
            class="w-full"
            required
        /></UFormField>
        <UFormField :label="tx('Consegna')" name="delivery"
          ><AppSelectMenu
            v-model="state.delivery"
            :items="deliveries"
            class="w-full"
        /></UFormField>
        <p class="ds-type-metadata ds-text-muted">
          {{ tx("Validità:") }} {{ settings.invitationTtlHours }}
          {{
            tx(
              "ore. Un nuovo invito alla stessa email sostituisce i precedenti ancora aperti.",
            )
          }}
        </p>
        <AppNotice color="error" :description="error" />
        <AppFormActions>
          <UButton
            type="submit"
            :loading="busy"
            trailing-icon="i-lucide-arrow-right"
          >
            {{ tx("Crea invito") }}
          </UButton>
        </AppFormActions>
      </UForm>
    </section>
    <section v-if="link" class="min-w-0 ds-stack-field">
      <AppNotice
        :title="notice"
        :color="deliveryFailed ? 'error' : 'success'"
      />
      <UFormField :label="tx('Link personale')" class="ds-mt-field"
        ><AppInput
          :model-value="link"
          readonly
          autocomplete="off"
          class="w-full"
          @focus="($event.target as HTMLInputElement).select()"
      /></UFormField>
      <p class="ds-mt-compact ds-type-metadata ds-text-muted">
        {{
          tx(
            "Il link viene mostrato solo ora. Condividilo attraverso un canale riservato alla persona invitata.",
          )
        }}
      </p>
      <div class="ds-mt-field flex ds-gap-compact">
        <UButton color="neutral" variant="outline" @click="copyLink">{{
          copied ? tx("Copiato") : tx("Copia link")
        }}</UButton><UButton variant="link" @click="hide">
          {{ tx("Nascondi") }}
        </UButton>
      </div>
    </section>
  </div>
</template>
