<script setup lang="ts">
import type { ModalProps } from "@nuxt/ui";
defineOptions({ inheritAttrs: false });
const props = withDefaults(
  defineProps<{
    open?: boolean;
    busy?: boolean;
    size?: "xs" | "sm" | "md" | "lg" | "xl";
    variant?: "default" | "confirm" | "settings";
    fullscreen?: boolean;
  }>(),
  {
    open: false,
    busy: false,
    size: "md",
    variant: "default",
    fullscreen: false,
  },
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
const modalUiKey = computed(() =>
  props.fullscreen
    ? "fullscreen"
    : props.variant === "default"
      ? props.size
      : props.variant,
);
</script>
<template>
  <UModal
    v-bind="$attrs"
    v-model:open="openModel"
    :dismissible="busy ? false : ($attrs.dismissible as boolean | undefined)"
    :close="busy ? false : ($attrs.close as ModalProps['close'])"
    :fullscreen="fullscreen"
    :ui="designUi.modal[modalUiKey]"
  >
    <template v-for="name in Object.keys($slots)" #[name]="slotProps">
      <slot :name="name" v-bind="slotProps || {}" />
    </template>
  </UModal>
</template>
