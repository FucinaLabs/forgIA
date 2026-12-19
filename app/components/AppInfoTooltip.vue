<script setup lang="ts">
defineProps<{
  text: string;
}>();
</script>

<template>
  <UTooltip>
    <button
      type="button"
      class="ds-text-muted inline-flex cursor-pointer items-center"
      :aria-label="text"
    >
      <UIcon
        name="i-lucide-info"
        class="ds-size-icon-small"
        aria-hidden="true"
      />
    </button>
    <template #content>
      <p class="ds-max-w-filter whitespace-normal leading-snug">
        {{ text }}
      </p>
    </template>
  </UTooltip>
</template>
