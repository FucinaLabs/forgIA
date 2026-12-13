<script setup lang="ts">
defineProps<{ value: string; answer?: boolean }>();
const { formatTime } = useAppLocale();
</script>

<template>
  <time
    :datetime="value"
    :class="answer ? 'ds-chat-time' : 'ds-timeline-clock'"
    class="ds-type-metadata ds-text-muted"
    :aria-label="`${formatTime(value)} UTC`"
  >
    <span>{{ formatTime(value) }}</span>
    <span v-if="!answer">UTC</span>
  </time>
</template>
