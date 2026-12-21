<script setup lang="ts">
const { tx, localizedSchema } = useAppLocale();
import type {
  AdminOverview,
  InstanceSettingsInput,
} from "#shared/types/identity";
import { settingsSchema } from "~/schemas/identity";
import { adminKeys } from "~/queries/admin";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{
  settings: AdminOverview["settings"];
  section?: "general" | "invitations";
}>();
const state = reactive<InstanceSettingsInput>({
  name: props.settings.name,
  description: props.settings.description,
  invitationTtlHours: props.settings.invitationTtlHours,
});
const baseline = ref({ ...state });
const dirty = computed(
  () =>
    state.name !== baseline.value.name ||
    state.description !== baseline.value.description ||
    state.invitationTtlHours !== baseline.value.invitationTtlHours,
);
const saved = ref(false);
const { identity, refreshIdentity } = useIdentity();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const { $queryClient } = useNuxtApp();
const uploader = ref<{ prepare: () => Promise<File | null | undefined> }>();
const logo = ref<File | null>();
const logoError = ref("");
const logoBusy = ref(false);
// Keep the revision the user saw. Saving settings refreshes identity and
// may otherwise silently adopt another session's newer logo revision.
const company = shallowRef(
  identity.value?.organizations?.find(
    (c) => c.id === identity.value?.organizationId,
  ),
);
const schema = computed(() =>
  props.section === "invitations"
    ? settingsSchema.pick({ invitationTtlHours: true })
    : settingsSchema.pick({ name: true, description: true }),
);
const { settings: mutation } = useAdminMutations();
const { isPending, error } = mutation;
function sync(settings: InstanceSettingsInput) {
  state.name = settings.name;
  state.description = settings.description;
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
    if (image === undefined) {
      await mutation.mutateAsync(schema.value.parse(state));
    } else {
      if (!company.value) throw Error(tx("Organizzazione non disponibile."));
      const profile = dirty.value
        ? settingsSchema.pick({ name: true, description: true }).parse(state)
        : undefined;
      let upload: File | FormData | null = image;
      if (profile && image) {
        upload = new FormData();
        upload.set("name", profile.name);
        upload.set("description", profile.description);
        upload.set("logo", image);
      }
      await request(
        `/api/organizations/${company.value.id}/photo`,
        image === null
          ? {
              method: "DELETE",
              body: { revision: company.value.revision || 0, profile },
              retry: 0,
            }
          : {
              method: "PUT",
              query: { revision: company.value.revision || 0 },
              body: upload,
              headers: profile ? undefined : { "content-type": image.type },
              retry: 0,
            },
      );
      logo.value = undefined;
      company.value = {
        ...company.value,
        hasPhoto: image !== null,
        revision: (company.value.revision ?? 0) + 1,
      };
      if (profile)
        await $queryClient.invalidateQueries({
          queryKey: adminKeys.all(scope),
        });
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
    variant="framed"
    :title="
      section === 'invitations'
        ? tx('Scadenza degli inviti')
        : tx('Dati dell’organizzazione')
    "
  >
    <UForm
      :schema="localizedSchema(schema)"
      :state="state"
      class="ds-stack-section"
      @submit="submit"
    >
      <template v-if="section === 'invitations'">
        <div class="ds-stack-section">
          <p class="ds-type-metadata ds-text-muted">
            {{
              tx(
                "Da 1 a 720 ore. Gli inviti già emessi mantengono la loro scadenza.",
              )
            }}
          </p>
          <UFormField name="invitationTtlHours" required class="w-full">
            <div
              class="flex flex-wrap items-center justify-between ds-gap-section"
            >
              <div class="flex items-center ds-gap-micro">
                <AppInput
                  v-model.number="state.invitationTtlHours"
                  type="number"
                  :min="1"
                  :max="720"
                  :aria-label="tx('Durata dei nuovi inviti (ore)')"
                  class="w-full sm:ds-w-label"
                  required
                />
                <span class="ds-type-body ds-text-muted">{{ tx("ore") }}</span>
              </div>
              <AppFormActions>
                <UButton
                  type="submit"
                  color="neutral"
                  variant="outline"
                  :loading="isPending || logoBusy"
                >
                  {{ tx("Salva durata") }}
                </UButton>
              </AppFormActions>
            </div>
          </UFormField>
        </div>
      </template>
      <template v-else>
        <UFormField :label="tx('Nome')" name="name" required
          ><AppInput
            v-model="state.name"
            :maxlength="120"
            class="w-full"
            required
        /></UFormField>
        <UFormField :label="tx('Descrizione')" name="description"
          ><UTextarea
            v-model="state.description"
            :maxlength="4000"
            :rows="4"
            :disabled="isPending || logoBusy"
            class="w-full"
        /></UFormField>
        <UFormField :label="tx('Logo')"
          ><AppImageUpload
            :key="company?.revision"
            ref="uploader"
            v-model="logo"
            :existing-url="
              company?.hasPhoto
                ? `/api/organizations/${company.id}/photo`
                : undefined
            "
            :disabled="isPending || logoBusy"
        /></UFormField>
      </template>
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
      <AppFormActions v-if="section !== 'invitations'"
        ><UButton
          type="submit"
          color="neutral"
          variant="outline"
          :loading="isPending || logoBusy"
        >
          {{ tx("Salva modifiche") }}
        </UButton></AppFormActions
      >
    </UForm>
  </AppSection>
</template>
