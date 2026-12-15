<script setup lang="ts">
import { ticketingCredentialSchema } from "#shared/schemas/ticketing";
const notice = useAppNotification();
import type { TicketingProviderId } from "#shared/ticketing/providers";
const props = defineProps<{
  systemId: string;
  provider: TicketingProviderId;
}>();
const open = defineModel<boolean>("open", { default: false });
const emit = defineEmits<{ saved: [] }>();
const { tx, localizedSchema } = useAppLocale();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const { $queryClient } = useNuxtApp();
const action = useAction();
const busy = action.busy;
const state = reactive({ key: "" });
watch(open, () => {
  state.key = "";
  action.error.value = "";
});
onBeforeUnmount(() => {
  state.key = "";
});
async function save() {
  await action.run(async () => {
    try {
      await request(`/api/ticketing/systems/${props.systemId}`, {
        method: "POST",
        body: { action: "credential", key: state.key },
        retry: 0,
      });
      open.value = false;
      await $queryClient.invalidateQueries({ queryKey: ["ticketing", scope] });
      notice.show({
        title: tx("Chiave personale collegata."),
        color: "success",
      });
      emit("saved");
    } finally {
      state.key = "";
    }
  });
}
</script>
<template>
  <AppModal
    size="sm"
    v-model:open="open"
    :title="tx('Chiave API personale')"
    :busy="busy"
    ><template #body
      ><UForm
        :state="state"
        :schema="localizedSchema(ticketingCredentialSchema)"
        class="ds-stack-field"
        @submit="save"
        ><p class="ds-type-body ds-text-muted">
          {{
            tx(
              "La chiave è personale, salvata cifrata e riutilizzata in tutti i progetti collegati a questo sistema nell’organizzazione.",
            )
          }}
        </p>
        <p v-if="provider === 'gitlab'" class="ds-type-body ds-text-muted">
          {{ tx("Usa un personal access token GitLab con ambito read_api.") }}
        </p>
        <p v-if="provider === 'github'" class="ds-type-body ds-text-muted">
          {{
            tx(
              "Usa un token personale GitHub con accesso ai repository scelti e permesso Issues in lettura.",
            )
          }}
        </p>
        <UFormField name="key" :label="tx('Chiave API')" required
          ><AppInput
            v-model="state.key"
            type="password"
            autocomplete="off"
            class="w-full" /></UFormField
        ><AppNotice
          color="error"
          :description="action.error.value"
        /><AppFormActions
          ><UButton type="submit" :loading="busy">{{
            tx("Verifica e salva")
          }}</UButton></AppFormActions
        ></UForm
      ></template
    ></AppModal
  >
</template>
