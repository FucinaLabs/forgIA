<script setup lang="ts">
defineProps<{ message: string; awaiting?: boolean; time?: string }>();
const { tx } = useAppLocale();
</script>

<template>
  <div
    class="flex items-start ds-gap-related"
    :class="{ 'ds-timeline-message-timed': time }"
  >
    <span class="ds-timeline-marker flex flex-col items-center">
      <span
        class="flex items-center justify-center ds-size-control-compact ds-radius-control ds-bg-elevated"
      >
        <UIcon
          name="i-lucide-bot"
          class="ds-size-icon"
          :class="awaiting ? 'ds-text-muted' : 'ds-text-success'"
          aria-hidden="true"
        />
      </span>
      <InterviewsTimelineTime v-if="time" :value="time" />
    </span>
    <span class="sr-only">{{
      tx(awaiting ? "Domanda in attesa di risposta" : "Domanda con risposta")
    }}</span>
    <div class="min-w-0 ds-stack-related">
      <p class="ds-type-body ds-font-semibold">Pi</p>
      <AppMarkdown :text="message" />
      <p v-if="awaiting" class="ds-type-body ds-text-muted">
        {{ tx("In attesa della tua risposta") }}
      </p>
    </div>
  </div>
</template>
