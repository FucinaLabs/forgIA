<script setup lang="ts">
const { tx, localizedSchema } = useAppLocale();
import { clientFieldsSchema } from "#shared/schemas/clients";
import type { ClientFields } from "#shared/types/clients";

const props = defineProps<{
  initial?: ClientFields;
  fieldsLocked?: boolean;
  logoUrl?: string;
  busy: boolean;
  error: string;
  submitLabel: string;
}>();
const emit = defineEmits<{
  save: [value: ClientFields, logo?: File | null];
  cancel: [];
}>();
const logo = ref<File | null>();
const uploader = ref<{ prepare: () => Promise<File | null | undefined> }>();
const logoError = ref("");
async function submit() {
  try {
    logo.value = await uploader.value?.prepare();
  } catch (error) {
    logoError.value = String((error as Error).message);
    return;
  }
  logoError.value = "";
  if (
    logo.value &&
    (logo.value.size > 2 * 1024 * 1024 ||
      !["image/png", "image/jpeg", "image/webp"].includes(logo.value.type))
  ) {
    logoError.value = tx("Usa PNG, JPEG o WebP fino a 2 MB.");
    return;
  }
  emit("save", clientFieldsSchema.parse(state), logo.value);
}
// One draft per editor. Background reads cannot overwrite unsaved text.
const state = reactive<ClientFields>({
  name: props.initial?.name || "",
  description: props.initial?.description || "",
});
</script>

<template>
  <UForm
    :state="state"
    :schema="localizedSchema(clientFieldsSchema)"
    class="ds-stack-group"
    @submit="submit"
  >
    <UFormField :label="tx('Nome')" name="name" required>
      <AppInput
        v-model="state.name"
        :maxlength="160"
        :disabled="busy || fieldsLocked"
        class="w-full"
        autocomplete="off"
      />
    </UFormField>
    <UFormField :label="tx('Descrizione')" name="description">
      <UTextarea
        v-model="state.description"
        :maxlength="4000"
        :rows="4"
        :disabled="busy || fieldsLocked"
        class="w-full"
      />
    </UFormField>
    <UFormField :label="tx('Logo')"
      ><AppImageUpload
        ref="uploader"
        v-model="logo"
        :existing-url="logoUrl"
        :disabled="busy"
    /></UFormField>
    <AppNotice color="error" :description="logoError || error" />
    <AppFormActions>
      <UButton type="submit" :loading="busy">{{ submitLabel }}</UButton>
      <UButton
        color="neutral"
        variant="outline"
        :disabled="busy"
        @click="emit('cancel')"
      >
        {{ tx("Annulla") }}
      </UButton>
    </AppFormActions>
  </UForm>
</template>
