<script setup lang="ts">
const { tx } = useAppLocale();
const props = defineProps<{
  open: boolean;
  title: string;
  confirmLabel: string;
  cancelLabel: string;
  description?: string;
  body?: string;
  error?: string;
  busy?: boolean;
  confirmationText?: string;
  confirmColor?: "primary" | "error";
  confirmationTone?: "positive" | "warning";
}>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  confirm: [];
}>();
const confirmation = ref("");
watch(
  () => props.open,
  () => {
    confirmation.value = "";
  },
);
const canConfirm = computed(
  () =>
    !props.confirmationText || confirmation.value === props.confirmationText,
);
const model = computed({
  get: () => props.open,
  set: (value: boolean) => emit("update:open", value),
});
</script>

<template>
  <AppModal
    v-model:open="model"
    variant="confirm"
    :title="tx(title)"
    :description="
      description || body ? tx(description || body || '') : undefined
    "
    :busy="busy"
  >
    <template #title>
      <span class="flex min-w-0 items-center ds-gap-compact">
        <UBadge
          v-if="confirmationText"
          :color="confirmationTone === 'positive' ? 'primary' : 'error'"
          variant="subtle"
          class="shrink-0 ds-p-related"
          aria-hidden="true"
        >
          <UIcon
            :name="
              confirmationTone === 'positive'
                ? 'i-lucide-circle-check'
                : 'i-lucide-shield-alert'
            "
            class="ds-size-icon"
          />
        </UBadge>
        <span class="break-words">{{ tx(title) }}</span>
      </span>
    </template>
    <template v-if="description || body" #description
      ><span class="sr-only">{{
        tx(description || body || "")
      }}</span></template
    >
    <template v-if="description || body || error || confirmationText" #body>
      <div class="ds-stack-field">
        <p v-if="description || body" class="ds-type-body ds-text-muted">
          {{ tx(description || body || "") }}
        </p>
        <slot />
        <AppConfirmationInput
          v-if="confirmationText"
          v-model="confirmation"
          :expected="confirmationText"
        />
        <AppNotice color="error" :description="error" />
      </div>
    </template>
    <template #footer>
      <UButton
        color="neutral"
        variant="outline"
        :disabled="busy"
        @click="model = false"
      >
        {{ tx(cancelLabel) }}
      </UButton>
      <UButton
        :color="confirmColor || (confirmationText ? 'error' : 'primary')"
        :loading="busy"
        :disabled="!canConfirm"
        @click="emit('confirm')"
      >
        {{ tx(confirmLabel) }}
      </UButton>
    </template>
  </AppModal>
</template>
