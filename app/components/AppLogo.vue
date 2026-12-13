<script setup lang="ts">
defineProps<{ compact?: boolean }>();
const { tx } = useAppLocale();
</script>
<template>
  <NuxtLink
    to="/"
    class="inline-flex shrink-0 items-center ds-gap-compact ds-radius-small ds-text-primary focus-visible:ds-focus-width focus-visible:ds-focus-offset focus-visible:ds-focus-color"
    :aria-label="tx('ForgIA — Vai alla panoramica')"
  >
    <span
      class="ds-size-control-compact shrink-0 ds-bg-accent ds-brand-mark"
      aria-hidden="true"
    />
    <span
      v-if="!compact"
      class="ds-type-metric ds-font-semibold ds-logo-spacing"
      aria-hidden="true"
    >
      Forg<span class="ds-text-link">IA</span></span
    >
  </NuxtLink>
</template>
