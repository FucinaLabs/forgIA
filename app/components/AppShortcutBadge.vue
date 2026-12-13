<script setup lang="ts">
defineProps<{
  label: string | number;
  visible?: boolean;
  modifier?: boolean;
}>();
</script>

<template>
  <kbd v-if="visible" class="ds-shortcut-badge" aria-hidden="true">
    <svg
      v-if="modifier"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="ds-shortcut-icon"
    >
      <path d="M3 3h6l6 18h6" />
      <path d="M14 3h7" />
    </svg>
    <span>{{ label }}</span>
  </kbd>
</template>
