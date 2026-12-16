<script setup lang="ts">
import { z } from "zod";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{ returnFocus?: () => void }>();
const open = defineModel<boolean>("open", { default: false });
const { tx, localizedSchema } = useAppLocale();
const create = useCreateOrganization();
const { change } = useOrganizationSwitch();
const request = useOrganizationFetch();
const state = reactive({ name: "", description: "" });
const schema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(4000),
});
const logo = ref<File | null>();
const uploader = ref<{ prepare: () => Promise<File | null | undefined> }>();
const busy = ref(false),
  error = ref(""),
  createdId = ref("");
async function submit() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const image = await uploader.value?.prepare();
    if (!createdId.value)
      createdId.value = (await create.mutateAsync(schema.parse(state))).id;
    if (image)
      await request(`/api/organizations/${createdId.value}/photo`, {
        method: "PUT",
        query: { revision: 0 },
        body: image,
        headers: { "content-type": image.type },
        retry: 0,
      });
    await change(createdId.value, "/impostazioni");
    open.value = false;
  } catch (cause) {
    error.value = formatActionError(cause);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <AppModal
    v-model:open="open"
    size="sm"
    :title="tx('Crea organizzazione')"
    :busy="busy"
    :content="{
      onCloseAutoFocus: (event: Event) => {
        event.preventDefault();
        props.returnFocus?.();
      },
    }"
  >
    <template #body
      ><UForm
        :state="state"
        :schema="localizedSchema(schema)"
        class="ds-stack-group"
        @submit="submit"
      >
        <UFormField :label="tx('Nome')" name="name" required
          ><AppInput
            v-model="state.name"
            :disabled="busy || !!createdId"
            :maxlength="120"
            class="w-full"
        /></UFormField>
        <UFormField :label="tx('Descrizione')" name="description"
          ><UTextarea
            v-model="state.description"
            :maxlength="4000"
            :rows="4"
            :disabled="busy || !!createdId"
            class="w-full"
        /></UFormField>
        <UFormField :label="tx('Logo')"
          ><AppImageUpload ref="uploader" v-model="logo" :disabled="busy"
        /></UFormField>
        <AppNotice color="error" :description="error" />
        <AppFormActions>
          <UButton type="submit" :loading="busy">{{
            tx("Crea organizzazione")
          }}</UButton><UButton
            color="neutral"
            variant="outline"
            :disabled="busy"
            @click="open = false"
            >{{ tx("Annulla") }}</UButton
          >
        </AppFormActions>
      </UForm></template
    ></AppModal
  >
</template>
