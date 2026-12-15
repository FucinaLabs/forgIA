<script setup lang="ts">
const props = defineProps<{ expected: string }>();
const model = defineModel<string>({ default: "" });
const { tx } = useAppLocale();
const copy = useAction();
const copied = ref(false);
watch(
  () => props.expected,
  () => {
    model.value = "";
    copied.value = false;
  },
);
async function copyExpected() {
  const result = await copy.run(async () => {
    await navigator.clipboard.writeText(props.expected);
    return true;
  });
  copied.value = !!result;
}
</script>
<template>
  <div class="ds-stack-field">
    <UFormField :label="tx('Testo richiesto')">
      <AppInput
        :model-value="expected"
        readonly
        class="w-full"
        :aria-label="tx('Testo richiesto')"
      >
        <template #trailing>
          <UButton
            type="button"
            color="neutral"
            variant="ghost"
            size="sm"
            :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
            :aria-label="copied ? tx('Copiato') : tx('Copia')"
            :loading="copy.busy.value"
            @click="copyExpected"
          />
        </template>
      </AppInput>
      <p v-if="copied" role="status" class="sr-only">
        {{ tx("Copiato") }}
      </p>
      <AppNotice color="error" :description="copy.error.value" />
    </UFormField>
    <UFormField :label="tx('Per confermare, inserisci:')">
      <AppInput
        v-model="model"
        class="w-full"
        autocomplete="off"
        :placeholder="tx('Digita {value0}', { value0: expected })"
      />
    </UFormField>
  </div>
</template>
