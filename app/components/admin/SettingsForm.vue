<script setup lang="ts">
const { tx, localizedSchema } = useAppLocale();
import type {
  AdminOverview,
  InstanceSettingsInput,
} from "#shared/types/identity";
import { settingsSchema } from "~/schemas/identity";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{
  settings: AdminOverview["settings"];
  section?: "general" | "invitations";
}>();
const state = reactive<InstanceSettingsInput>({
  name: props.settings.name,
  invitationTtlHours: props.settings.invitationTtlHours,
});
const baseline = ref({ ...state });
const dirty = computed(
  () =>
    state.name !== baseline.value.name ||
    state.invitationTtlHours !== baseline.value.invitationTtlHours,
);
const saved = ref(false);
const { identity, refreshIdentity } = useIdentity();
const request = useOrganizationFetch();
const uploader = ref<{ prepare: () => Promise<File | null | undefined> }>();
const logo = ref<File | null>();
const logoError = ref("");
const logoBusy = ref(false);
const company = computed(() =>
  identity.value?.organizations?.find(
    (c) => c.id === identity.value?.organizationId,
  ),
);
const schema = computed(() =>
  props.section === "invitations"
    ? settingsSchema.pick({ invitationTtlHours: true })
    : settingsSchema.pick({ name: true }),
);
const { settings: mutation } = useAdminMutations();
const { isPending, error } = mutation;
function sync(settings: InstanceSettingsInput) {
  state.name = settings.name;
  state.invitationTtlHours = settings.invitationTtlHours;
  baseline.value = { ...state };
}
watch(
  () => props.settings,
  (settings) => {
    if (!dirty.value) sync(settings);
  },
);
watch(state, () => {
  saved.value = false;
});
async function submit() {
  if (logoBusy.value) return;
  saved.value = false;
  try {
    logoBusy.value = true;
    logoError.value = "";
    const image =
      props.section === "invitations"
        ? undefined
        : await uploader.value?.prepare();
    await mutation.mutateAsync(schema.value.parse(state));
    if (image !== undefined && company.value) {
      await request(
        `/api/organizations/${company.value.id}/photo`,
        image === null
          ? {
              method: "DELETE",
              body: { revision: company.value.revision || 0 },
              retry: 0,
            }
          : {
              method: "PUT",
              query: { revision: company.value.revision || 0 },
              body: image,
              headers: { "content-type": image.type },
              retry: 0,
            },
      );
      await refreshIdentity();
    }
    sync(props.settings);
    await nextTick();
    saved.value = true;
  } catch (cause) {
    logoError.value = formatActionError(cause);
  } finally {
    logoBusy.value = false;
  }
}
</script>

<template>
  <AppSection
    variant="surface"
    :title="
      section === 'invitations'
        ? tx('Scadenza degli inviti')
        : tx('Dati dell’organizzazione')
    "
  >
    <UForm
      :schema="localizedSchema(schema)"
      :state="state"
      class="ds-width-form ds-stack-section"
      @submit="submit"
    >
      <UFormField
        v-if="section !== 'invitations'"
        :label="tx('Nome')"
        name="name"
        required
        ><AppInput
          v-model="state.name"
          :maxlength="120"
          class="w-full"
          required
      /></UFormField>
      <UFormField
        v-if="section === 'invitations'"
        :label="tx('Durata dei nuovi inviti (ore)')"
        name="invitationTtlHours"
        :description="
          tx(
            'Da 1 a 720 ore. Gli inviti già emessi mantengono la loro scadenza.',
          )
        "
        required
        ><AppInput
          v-model.number="state.invitationTtlHours"
          type="number"
          :min="1"
          :max="720"
          class="ds-mt-related w-full sm:ds-w-label"
          required
      /></UFormField>
      <UFormField v-if="section !== 'invitations'" :label="tx('Logo')"
        ><AppImageUpload
          ref="uploader"
          v-model="logo"
          :existing-url="
            company?.hasPhoto
              ? `/api/organizations/${company.id}/photo`
              : undefined
          "
          :disabled="isPending || logoBusy"
      /></UFormField>
      <AppNotice
        color="error"
        :description="
          logoError || (error ? formatActionError(error) : undefined)
        "
      />
      <AppNotice
        v-if="saved"
        color="success"
        :title="tx('Impostazioni salvate.')"
      />
      <AppFormActions align="start"
        ><UButton
          type="submit"
          color="neutral"
          variant="outline"
          :loading="isPending || logoBusy"
        >
          {{ tx("Salva impostazioni") }}
        </UButton></AppFormActions
      >
    </UForm>
  </AppSection>
</template>
