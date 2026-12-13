<script setup lang="ts">
import { UInput } from "#components";
import type { InputProps } from "@nuxt/ui";
defineOptions({ inheritAttrs: false });
const props = defineProps<{ type?: InputProps["type"] }>();
const { tx } = useAppLocale();
const visible = ref(false);
const input = useTemplateRef<{ inputRef: HTMLInputElement }>("input");
watch(
  () => props.type,
  () => {
    visible.value = false;
  },
);
async function toggleVisibility() {
  const field = input.value?.inputRef;
  const focused = field === document.activeElement;
  const start = field?.selectionStart;
  const end = field?.selectionEnd;
  visible.value = !visible.value;
  await nextTick();
  if (focused && field) {
    field.focus({ preventScroll: true });
    if (start != null && end != null) field.setSelectionRange(start, end);
  }
}
</script>
<template>
  <UInput
    ref="input"
    :class="{ 'ds-masked-input': type === 'password' }"
    v-bind="$attrs"
    :type="type === 'password' && visible ? 'text' : type"
  >
    <template
      v-for="name in Object.keys($slots).filter((name) => name !== 'trailing')"
      #[name]="slotProps"
      ><slot :name="name" v-bind="slotProps || {}"
    /></template>
    <template
      v-if="type === 'password' || $slots.trailing"
      #trailing="slotProps"
    >
      <slot name="trailing" v-bind="slotProps || {}" />
      <UButton
        v-if="type === 'password'"
        type="button"
        color="neutral"
        variant="link"
        size="sm"
        :icon="visible ? 'i-lucide-eye-off' : 'i-lucide-eye'"
        :aria-label="
          visible ? tx('Nascondi contenuto') : tx('Mostra contenuto')
        "
        :aria-pressed="visible"
        :disabled="!!$attrs.disabled"
        @pointerdown.prevent
        @click="toggleVisibility"
      />
    </template>
  </UInput>
</template>
