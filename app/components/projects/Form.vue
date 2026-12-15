<script setup lang="ts">
const { tx, localizedSchema } = useAppLocale();
import {
  projectFieldsSchema,
  projectCreateSchema,
} from "#shared/schemas/projects";
import type { ProjectCreateInput, ProjectFields } from "#shared/types/projects";
const props = defineProps<{
  initial?: ProjectFields;
  logoUrl?: string;
  fieldsLocked?: boolean;
  clientId?: string;
  clientName?: string;
  busy: boolean;
  error: string;
}>();
const emit = defineEmits<{
  create: [input: ProjectCreateInput];
  save: [input: ProjectFields, logo?: File | null];
  cancel: [];
}>();
const state = reactive({
  name: props.initial?.name || "",
  description: props.initial?.description || "",
  ...(!props.initial ? { clientId: props.clientId || "" } : {}),
});
const logo = ref<File | null>();
const uploader = ref<{ prepare: () => Promise<File | null | undefined> }>();
const logoError = ref("");
async function submit() {
  let image: File | null | undefined;
  try {
    image = await uploader.value?.prepare();
  } catch (cause) {
    logoError.value = String((cause as Error).message);
    return;
  }
  logoError.value = "";
  if (props.initial) emit("save", projectFieldsSchema.parse(state), image);
  else emit("create", projectCreateSchema.parse(state));
}
</script>
<template>
  <UForm
    :state="state"
    :schema="
      localizedSchema(initial ? projectFieldsSchema : projectCreateSchema)
    "
    class="ds-stack-group"
    @submit="submit"
  >
    <UFormField v-if="!initial" :label="tx('Cliente')" name="clientId" required
      ><ProjectsClientPicker
        v-model="state.clientId!"
        :initial-option="
          clientId && clientName
            ? { id: clientId, name: clientName }
            : undefined
        "
    /></UFormField>
    <UFormField :label="tx('Nome')" name="name" required
      ><AppInput
        v-model="state.name"
        :maxlength="160"
        :disabled="busy || fieldsLocked"
        autocomplete="off"
        class="w-full"
    /></UFormField>
    <UFormField :label="tx('Descrizione')" name="description"
      ><UTextarea
        v-model="state.description"
        :maxlength="4000"
        :rows="4"
        :disabled="busy || fieldsLocked"
        class="w-full"
    /></UFormField>
    <UFormField v-if="initial" :label="tx('Logo')"
      ><AppImageUpload
        ref="uploader"
        v-model="logo"
        :existing-url="logoUrl"
        :disabled="busy"
    /></UFormField>
    <AppNotice color="error" :description="logoError || error" />
    <AppFormActions>
      <UButton type="submit" :loading="busy">{{
        initial ? tx("Salva modifiche") : tx("Crea progetto")
      }}</UButton><UButton
        color="neutral"
        variant="outline"
        :disabled="busy || fieldsLocked"
        @click="emit('cancel')"
      >
        {{ tx("Annulla") }}
      </UButton>
    </AppFormActions>
  </UForm>
</template>
