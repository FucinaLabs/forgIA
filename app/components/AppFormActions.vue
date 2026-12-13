<script setup lang="ts">
withDefaults(defineProps<{ align?: "start" | "end" }>(), { align: "end" });
</script>
<template>
  <div
    class="flex flex-wrap ds-gap-compact"
    :class="align === 'start' ? 'justify-start' : 'justify-end'"
  >
    <slot />
  </div>
</template>
