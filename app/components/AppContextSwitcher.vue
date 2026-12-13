<script setup lang="ts">
defineProps<{ reference?: HTMLElement; label: string; disabled?: boolean }>();
const open = defineModel<boolean>("open", { default: false });
const trigger = useTemplateRef<{ $el: HTMLButtonElement }>("trigger");
defineExpose({ focus: () => trigger.value?.$el.focus() });
</script>
<template>
  <UPopover
    v-model:open="open"
    :reference="reference"
    :content="{ align: 'start', collisionPadding: 16 }"
    ><UButton
      ref="trigger"
      icon="i-lucide-chevrons-up-down"
      :aria-label="label"
      :disabled="disabled"
      color="neutral"
      variant="ghost"
      size="sm"
      class="shrink-0" /><template #content><slot /></template
  ></UPopover>
</template>
