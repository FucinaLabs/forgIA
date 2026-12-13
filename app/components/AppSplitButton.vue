<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
const props = defineProps<{
  label: string;
  icon?: string;
  items: DropdownMenuItem[];
  menuLabel: string;
  disabled?: boolean;
  primaryDisabled?: boolean;
  loading?: boolean;
}>();
const emit = defineEmits<{ click: [] }>();
const button = ref<{ $el: HTMLButtonElement } | null>(null);
const menuButton = ref<{ $el: HTMLButtonElement } | null>(null);
defineExpose({
  focus: () => button.value?.$el?.focus(),
  focusMenu: () => (menuButton.value || button.value)?.$el?.focus(),
});
</script>
<template>
  <div class="inline-flex shrink-0 items-stretch">
    <UButton
      ref="button"
      :icon="icon"
      :disabled="disabled || primaryDisabled"
      :loading="loading"
      :class="items.length ? 'ds-joined-start' : ''"
      @click="emit('click')"
      >{{ label }}</UButton
    >
    <UDropdownMenu
      v-if="items.length"
      :items="props.items"
      :content="{ align: 'end', sideOffset: 6 }"
    >
      <UButton
        ref="menuButton"
        icon="i-lucide-chevron-down"
        :aria-label="menuLabel"
        :disabled="disabled"
        class="ds-joined-end ds-divider-start ds-border"
      />
    </UDropdownMenu>
  </div>
</template>
