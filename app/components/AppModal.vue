<script setup lang="ts">
import type { ModalProps } from "@nuxt/ui";
defineOptions({ inheritAttrs: false });
const props = withDefaults(
  defineProps<{
    open?: boolean;
    busy?: boolean;
    size?: "xs" | "sm" | "md" | "lg" | "xl";
    variant?: "default" | "confirm" | "settings";
  }>(),
  { open: false, busy: false, size: "md", variant: "default" },
);
const emit = defineEmits<{ "update:open": [value: boolean] }>();
const openModel = computed({
  get: () => props.open,
  set: (value: boolean) => {
    if (!value && props.busy) return;
    emit("update:open", value);
  },
});
const { designUi } = useDesignSystem();
</script>
<template>
  <UModal
    v-bind="$attrs"
    v-model:open="openModel"
    :dismissible="busy ? false : ($attrs.dismissible as boolean | undefined)"
    :close="busy ? false : ($attrs.close as ModalProps['close'])"
    :ui="designUi.modal[variant === 'default' ? size : variant]"
  >
    <template v-for="name in Object.keys($slots)" #[name]="slotProps">
      <slot :name="name" v-bind="slotProps || {}" />
    </template>
  </UModal>
</template>
